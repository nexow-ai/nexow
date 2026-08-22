
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persist hidden tiles ──────────────────────────────────────────────────
  const TILE_IDS = ['dog','xkcd','fact','iss','advice','quote'];
  const savedHidden = ctx.state.hidden || [];
  let hidden = new Set(savedHidden);

  // ── ISS ground track history ──────────────────────────────────────────────
  const issTrack = []; // [{lat,lng,ts}]
  const MAX_TRACK = 30;

  // ── root styles ───────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    height: 100%;
    overflow-y: auto;
    box-sizing: border-box;
    padding: 12px;
  `;

  // ── CSS injection ─────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    .pg-toolbar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
    .pg-title { font-weight:700; font-size:15px; flex:1; min-width:120px; }
    .pg-surprise { background:${colors.accent}; color:#fff; border:none; border-radius:8px;
      padding:7px 16px; font-size:13px; font-weight:600; cursor:pointer; transition:opacity .15s; }
    .pg-surprise:hover { opacity:.85; }
    .pg-hide-bar { display:flex; gap:6px; flex-wrap:wrap; }
    .pg-pill { background:${dark?'#ffffff18':'#00000012'}; border:1px solid ${dark?'#ffffff22':'#0000001a'};
      border-radius:20px; padding:3px 10px; font-size:11px; cursor:pointer; user-select:none;
      transition:background .15s, opacity .15s; white-space:nowrap; }
    .pg-pill.active { background:${colors.accent}22; border-color:${colors.accent}88; color:${colors.accent}; }
    .pg-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:12px; }
    .pg-tile { background:${dark?'#ffffff0d':'#00000008'}; border:1px solid ${dark?'#ffffff18':'#0000001a'};
      border-radius:12px; padding:14px; display:flex; flex-direction:column; gap:8px;
      transition:opacity .3s, transform .3s; }
    .pg-tile.hidden { display:none; }
    .pg-tile-header { display:flex; align-items:center; justify-content:space-between; }
    .pg-tile-label { font-weight:700; font-size:13px; }
    .pg-tile-actions { display:flex; gap:6px; align-items:center; }
    .pg-refresh { background:${dark?'#ffffff18':'#00000012'}; border:none; border-radius:6px;
      width:28px; height:28px; font-size:13px; cursor:pointer; display:flex; align-items:center;
      justify-content:center; transition:background .15s; }
    .pg-refresh:hover { background:${dark?'#ffffff28':'#00000020'}; }
    .pg-raw-btn { background:transparent; border:1px solid ${dark?'#ffffff33':'#00000022'};
      border-radius:6px; padding:2px 8px; font-size:10px; cursor:pointer; color:${colors.text};
      opacity:.7; transition:all .15s; white-space:nowrap; }
    .pg-raw-btn.open { border-color:${colors.accent}; color:${colors.accent}; opacity:1; }
    .pg-endpoint { font-family:monospace; font-size:10px; opacity:.5; word-break:break-all;
      line-height:1.4; }
    .pg-content { flex:1; min-height:60px; }
    .pg-raw { background:${dark?'#0006':'#0001'}; border-radius:8px; padding:10px;
      font-family:monospace; font-size:10px; line-height:1.6; overflow:auto; max-height:200px;
      white-space:pre-wrap; word-break:break-all; display:none; }
    .pg-raw.open { display:block; }
    .pg-status { font-size:12px; opacity:.6; padding:6px 0; }
    .pg-spinning { display:inline-block; animation:pg-spin .8s linear infinite; }
    @keyframes pg-spin { to { transform:rotate(360deg); } }
    .pg-dog-img { width:100%; max-height:180px; object-fit:cover; border-radius:8px; }
    .pg-xkcd-img { width:100%; max-height:200px; object-fit:contain; border-radius:4px; }
    .pg-fact-text { font-size:13px; line-height:1.6; }
    .pg-quote-text { font-size:13px; line-height:1.6; font-style:italic; }
    .pg-quote-author { font-size:11px; opacity:.6; text-align:right; margin-top:4px; }
    .pg-advice-text { font-size:13px; line-height:1.6; }
    .pg-iss-info { font-size:12px; line-height:1.9; }
    .pg-iss-info b { opacity:.7; font-weight:500; }
    #pg-iss-map { width:100%; height:180px; border-radius:8px; overflow:hidden; margin-top:4px; }
    .json-key { color:${dark?'#79c0ff':'#0070f3'}; }
    .json-str { color:${dark?'#a5d6ff':'#067d17'}; }
    .json-num { color:${dark?'#ff9580':'#c76b00'}; }
    .json-bool { color:${dark?'#ff7b72':'#a626a4'}; }
    .json-null { color:#888; }
  `;
  document.head.appendChild(style);
  ctx.onCleanup(() => style.remove());

  // ── layout ────────────────────────────────────────────────────────────────
  root.innerHTML = `
    <div class="pg-toolbar">
      <span class="pg-title">🔌 Public API Playground</span>
      <button class="pg-surprise">✨ Surprise me</button>
      <div class="pg-hide-bar"></div>
    </div>
    <div class="pg-grid"></div>
  `;

  const grid = root.querySelector('.pg-grid');
  const hideBar = root.querySelector('.pg-hide-bar');
  const surpriseBtn = root.querySelector('.pg-surprise');

  // ── tile definitions ──────────────────────────────────────────────────────
  const TILES = [
    { id:'dog',    emoji:'🐶', label:'Random Dog',   endpoint:'https://dog.ceo/api/breeds/image/random' },
    { id:'xkcd',   emoji:'🎨', label:'Today\'s XKCD', endpoint:'https://xkcd.com/info.0.json' },
    { id:'fact',   emoji:'🧠', label:'Random Fact',   endpoint:'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en' },
    { id:'iss',    emoji:'🛸', label:'ISS Location',  endpoint:'https://api.wheretheiss.at/v1/satellites/25544' },
    { id:'advice', emoji:'💡', label:'Advice',        endpoint:'https://api.adviceslip.com/advice' },
    { id:'quote',  emoji:'✨', label:'Random Quote',  endpoint:'https://zenquotes.io/api/random' },
  ];

  // ── raw JSON syntax highlighter ───────────────────────────────────────────
  function highlight(obj) {
    const s = JSON.stringify(obj, null, 2);
    return s.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+\.?\d*([eE][+-]?\d+)?)/g, m => {
      if (/^"/.test(m)) return m.endsWith(':') ? `<span class="json-key">${m}</span>` : `<span class="json-str">${m}</span>`;
      if (/true|false/.test(m)) return `<span class="json-bool">${m}</span>`;
      if (/null/.test(m)) return `<span class="json-null">${m}</span>`;
      return `<span class="json-num">${m}</span>`;
    });
  }

  // ── tile state ─────────────────────────────────────────────────────────────
  const tileData = {}; // id -> raw response object
  const tileEls  = {}; // id -> { tile, content, raw, rawBtn, refreshBtn }

  // ── build pill buttons ────────────────────────────────────────────────────
  TILES.forEach(t => {
    const pill = document.createElement('span');
    pill.className = 'pg-pill' + (hidden.has(t.id) ? '' : ' active');
    pill.textContent = t.emoji + ' ' + t.label;
    pill.dataset.id = t.id;
    pill.onclick = () => {
      if (hidden.has(t.id)) { hidden.delete(t.id); pill.classList.add('active'); }
      else { hidden.add(t.id); pill.classList.remove('active'); }
      ctx.setState({ hidden: [...hidden] });
      applyVisibility();
    };
    hideBar.appendChild(pill);
  });

  // ── build tile DOM ────────────────────────────────────────────────────────
  TILES.forEach(t => {
    const tile = document.createElement('div');
    tile.className = 'pg-tile' + (hidden.has(t.id) ? ' hidden' : '');
    tile.id = 'tile-' + t.id;
    tile.innerHTML = `
      <div class="pg-tile-header">
        <span class="pg-tile-label">${t.emoji} ${t.label}</span>
        <div class="pg-tile-actions">
          <button class="pg-raw-btn" title="Toggle raw JSON">{ } Raw</button>
          <button class="pg-refresh" title="Refresh">↻</button>
        </div>
      </div>
      <div class="pg-endpoint">${t.endpoint}</div>
      <div class="pg-content"><span class="pg-status">Loading…</span></div>
      <div class="pg-raw"></div>
    `;
    grid.appendChild(tile);
    const rawBtn = tile.querySelector('.pg-raw-btn');
    const rawEl  = tile.querySelector('.pg-raw');
    rawBtn.onclick = () => {
      const open = rawEl.classList.toggle('open');
      rawBtn.classList.toggle('open', open);
      if (open && tileData[t.id]) rawEl.innerHTML = highlight(tileData[t.id]);
    };
    tile.querySelector('.pg-refresh').onclick = () => fetchTile(t.id);
    tileEls[t.id] = { tile, content: tile.querySelector('.pg-content'), raw: rawEl, rawBtn };
  });

  function applyVisibility() {
    TILES.forEach(t => {
      tileEls[t.id].tile.classList.toggle('hidden', hidden.has(t.id));
    });
  }

  // ── ISS map (Leaflet) ──────────────────────────────────────────────────────
  let leafletMap = null, issMarker = null, trackLine = null, L = null;

  async function initISSMap(lat, lng) {
    if (leafletMap) return;
    const issContent = tileEls.iss.content;
    // ensure map container exists inside the content div
    let mapDiv = issContent.querySelector('#pg-iss-map');
    if (!mapDiv) {
      mapDiv = document.createElement('div');
      mapDiv.id = 'pg-iss-map';
      issContent.appendChild(mapDiv);
    }

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(link);

    L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    L.Icon.Default.mergeOptions({
      iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
      iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
      shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
    });

    leafletMap = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: false }).setView([lat, lng], 2);
    L.control.zoom({ position: 'bottomright' }).addTo(leafletMap);
    L.tileLayer(ctx.map.tileUrl('satellite'), {
      attribution: ctx.map.attributionFor('satellite'),
      maxZoom: ctx.map.maxZoom,
      maxNativeZoom: ctx.map.maxNativeZoomFor('satellite'),
    }).addTo(leafletMap);
    L.tileLayer(ctx.map.labelsUrl(), {
      maxZoom: ctx.map.maxZoom,
      maxNativeZoom: ctx.map.maxNativeZoomFor('satellite'),
    }).addTo(leafletMap);

    const issIcon = L.divIcon({
      html: '🛸',
      className: '',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
    issMarker = L.marker([lat, lng], { icon: issIcon }).addTo(leafletMap);
    trackLine  = L.polyline([], { color: colors.accent, weight: 2, opacity: 0.7 }).addTo(leafletMap);

    const ro = new ResizeObserver(() => leafletMap && leafletMap.invalidateSize());
    ro.observe(mapDiv);
    ctx.onCleanup(() => ro.disconnect());
  }

  function updateISSMap(lat, lng) {
    if (!leafletMap || !L) return;
    issMarker.setLatLng([lat, lng]);
    issTrack.push([lat, lng]);
    if (issTrack.length > MAX_TRACK) issTrack.shift();
    trackLine.setLatLngs(issTrack);
    leafletMap.panTo([lat, lng], { animate: true, duration: 1.2 });
  }

  // ── fetchers ──────────────────────────────────────────────────────────────
  const fetchers = {
    async dog() {
      const r = await ctx.data.http({ url:'https://dog.ceo/api/breeds/image/random', cacheSeconds:0 });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      const d = r.data;
      const imgUrl = ctx.image(d.message);
      return {
        raw: d,
        html: `<img class="pg-dog-img" src="${imgUrl}" alt="dog">`,
      };
    },
    async xkcd() {
      const r = await ctx.data.http({ url:'https://xkcd.com/info.0.json', cacheSeconds:0 });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      const d = r.data;
      const imgUrl = ctx.image(d.img);
      return {
        raw: d,
        html: `<div style="font-weight:600;font-size:12px;margin-bottom:6px">#${d.num}: ${d.title}</div>
               <img class="pg-xkcd-img" src="${imgUrl}" alt="${d.alt}">
               <div style="font-size:10px;opacity:.5;margin-top:4px">${d.alt}</div>`,
      };
    },
    async fact() {
      const r = await ctx.data.http({ url:'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en', cacheSeconds:0 });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      const d = r.data;
      return { raw: d, html: `<div class="pg-fact-text">${d.text}</div>` };
    },
    async iss() {
      const r = await ctx.data.http({ url:'https://api.wheretheiss.at/v1/satellites/25544', cacheSeconds:0 });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      const d = r.data;
      const lat  = d.latitude.toFixed(4);
      const lng  = d.longitude.toFixed(4);
      const alt  = (d.altitude).toFixed(1);
      const spd  = (d.velocity).toFixed(1);
      const vis  = d.visibility === 'daylight' ? '☀️ Daylight' : '🌙 Eclipse';
      return {
        raw: d,
        lat: d.latitude, lng: d.longitude,
        html: `<div class="pg-iss-info">
          <b>Lat</b> ${lat}° &nbsp; <b>Lng</b> ${lng}°<br>
          <b>Altitude</b> ${alt} km &nbsp; <b>Speed</b> ${spd} km/h<br>
          <b>Visibility</b> ${vis}
        </div>`,
      };
    },
    async advice() {
      const r = await ctx.data.http({ url:'https://api.adviceslip.com/advice', cacheSeconds:0 });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      const d = r.data;
      return { raw: d, html: `<div class="pg-advice-text">💬 ${d.slip.advice}</div>` };
    },
    async quote() {
      const r = await ctx.data.http({ url:'https://zenquotes.io/api/random', cacheSeconds:0 });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      const d = r.data;
      const q = Array.isArray(d) ? d[0] : d;
      return {
        raw: d,
        html: `<div class="pg-quote-text">"${q.q}"</div><div class="pg-quote-author">— ${q.a}</div>`,
      };
    },
  };

  // ── fetchTile ─────────────────────────────────────────────────────────────
  async function fetchTile(id) {
    const el = tileEls[id];
    el.content.innerHTML = `<span class="pg-status"><span class="pg-spinning">↻</span> Loading…</span>`;
    try {
      const result = await fetchers[id]();
      tileData[id] = result.raw;

      // build content
      let html = result.html;

      // for ISS, append map container placeholder after info html
      if (id === 'iss') {
        el.content.innerHTML = html;
        // ensure map div
        let mapDiv = el.content.querySelector('#pg-iss-map');
        if (!mapDiv) {
          mapDiv = document.createElement('div');
          mapDiv.id = 'pg-iss-map';
          el.content.appendChild(mapDiv);
        }
        if (!leafletMap) {
          await initISSMap(result.lat, result.lng);
        } else {
          updateISSMap(result.lat, result.lng);
        }
        // also keep map visible after re-renders
        if (leafletMap) setTimeout(() => leafletMap.invalidateSize(), 100);
      } else {
        el.content.innerHTML = html;
      }

      // update raw panel if open
      if (el.raw.classList.contains('open')) {
        el.raw.innerHTML = highlight(tileData[id]);
      }
    } catch(e) {
      el.content.innerHTML = `<span class="pg-status" style="color:${colors.down||'#e55'}">⚠ ${e.message}</span>`;
    }
  }

  // ── surprise me ───────────────────────────────────────────────────────────
  surpriseBtn.onclick = async () => {
    surpriseBtn.disabled = true;
    surpriseBtn.textContent = '⏳ Fetching…';
    const visibleIds = TILE_IDS.filter(id => !hidden.has(id));
    for (let i = 0; i < visibleIds.length; i++) {
      setTimeout(() => fetchTile(visibleIds[i]), i * 180);
    }
    setTimeout(() => {
      surpriseBtn.disabled = false;
      surpriseBtn.textContent = '✨ Surprise me';
    }, visibleIds.length * 180 + 800);
  };

  // ── initial load ───────────────────────────────────────────────────────────
  TILE_IDS.forEach((id, i) => {
    setTimeout(() => fetchTile(id), i * 150);
  });

  // ── ISS auto-refresh every 10 s ───────────────────────────────────────────
  const issInterval = setInterval(() => {
    if (!hidden.has('iss')) fetchTile('iss');
  }, 10000);
  ctx.onCleanup(() => clearInterval(issInterval));

  // ── cleanup ───────────────────────────────────────────────────────────────
  ctx.onCleanup(() => {
    if (leafletMap) { leafletMap.remove(); leafletMap = null; }
  });
}
