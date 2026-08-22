export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persist state ──────────────────────────────────────────────────────────
  const DEFAULT_PLACE   = 'Covent Garden, London';
  const DEFAULT_RADIUS  = 500;
  const DEFAULT_CATS    = ['cafe', 'pharmacy', 'atm', 'hospital'];

  let place    = ctx.state.place    ?? DEFAULT_PLACE;
  let radius   = ctx.state.radius   ?? DEFAULT_RADIUS;
  let activeCats = new Set(ctx.state.activeCats ?? DEFAULT_CATS);

  // ── category config ────────────────────────────────────────────────────────
  const CATS = [
    { id: 'cafe',      label: 'Café',       icon: '☕', color: '#e67e22', tag: '"amenity"="cafe"'      },
    { id: 'pharmacy',  label: 'Pharmacy',   icon: '💊', color: '#27ae60', tag: '"amenity"="pharmacy"'  },
    { id: 'atm',       label: 'ATM',        icon: '🏧', color: '#2980b9', tag: '"amenity"="atm"'       },
    { id: 'hospital',  label: 'Hospital',   icon: '🏥', color: '#e74c3c', tag: '"amenity"="hospital"'  },
  ];

  // ── layout ─────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;overflow:hidden;`;

  ctx.mount.innerHTML = `
    <style>
      .np-toolbar{display:flex;gap:8px;align-items:center;padding:8px 10px;background:${colors.background};border-bottom:1px solid ${colors.grid};flex-wrap:wrap;}
      .np-search{flex:1;min-width:140px;display:flex;gap:6px;}
      .np-search input{flex:1;padding:5px 9px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#2a2a2a':'#fff'};color:${colors.text};font-size:13px;outline:none;}
      .np-search input:focus{border-color:${colors.accent};}
      .np-btn{padding:5px 12px;border-radius:6px;border:none;background:${colors.accent};color:#fff;font-size:13px;cursor:pointer;white-space:nowrap;}
      .np-btn:hover{opacity:.85;}
      .np-radius{display:flex;align-items:center;gap:5px;font-size:12px;color:${colors.text};}
      .np-radius input{width:70px;padding:4px 7px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#2a2a2a':'#fff'};color:${colors.text};font-size:12px;}
      .np-cats{display:flex;gap:5px;flex-wrap:wrap;padding:6px 10px;border-bottom:1px solid ${colors.grid};}
      .np-cat{display:flex;align-items:center;gap:4px;padding:3px 10px;border-radius:14px;border:2px solid transparent;font-size:12px;cursor:pointer;user-select:none;transition:opacity .15s;}
      .np-cat.off{opacity:.35;}
      .np-body{display:flex;flex:1;min-height:0;}
      .np-map{flex:1;min-width:0;}
      .np-list{width:220px;overflow-y:auto;border-left:1px solid ${colors.grid};background:${dark?'#1a1a1a':colors.background};}
      .np-list-hdr{padding:7px 10px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:${colors.text};opacity:.6;border-bottom:1px solid ${colors.grid};position:sticky;top:0;background:${dark?'#1a1a1a':colors.background};}
      .np-row{display:flex;align-items:flex-start;gap:7px;padding:7px 10px;border-bottom:1px solid ${colors.grid};cursor:pointer;transition:background .1s;font-size:12px;}
      .np-row:hover{background:${dark?'#252525':'#f5f5f5'};}
      .np-row.active{background:${dark?'#2a3040':'#e8f0fe'};}
      .np-row-icon{font-size:15px;line-height:1;margin-top:1px;}
      .np-row-info{flex:1;min-width:0;}
      .np-row-name{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .np-row-dist{color:${colors.text};opacity:.55;margin-top:2px;}
      .np-status{padding:10px;font-size:12px;opacity:.6;text-align:center;}
      .np-empty{display:flex;align-items:center;justify-content:center;flex:1;opacity:.5;font-size:13px;padding:20px;text-align:center;}
    </style>

    <div class="np-toolbar">
      <div class="np-search">
        <input id="np-input" type="text" placeholder="Place name…" value="${place.replace(/"/g,'&quot;')}">
        <button class="np-btn" id="np-go">Search</button>
      </div>
      <div class="np-radius">
        <span>Radius</span>
        <input id="np-radius" type="number" min="100" max="5000" step="100" value="${radius}">
        <span>m</span>
      </div>
    </div>

    <div class="np-cats" id="np-cats">
      ${CATS.map(c => `
        <div class="np-cat ${activeCats.has(c.id)?'':'off'}" data-id="${c.id}"
             style="background:${activeCats.has(c.id)?c.color+'22':'transparent'};border-color:${c.color};">
          <span>${c.icon}</span><span style="color:${c.color};font-weight:600;">${c.label}</span>
          <span id="cnt-${c.id}" style="color:${colors.text};opacity:.5;"></span>
        </div>`).join('')}
    </div>

    <div class="np-body">
      <div class="np-map" id="np-map"></div>
      <div class="np-list" id="np-list">
        <div class="np-list-hdr">Nearest first</div>
        <div id="np-rows"><div class="np-status">Searching…</div></div>
      </div>
    </div>
  `;

  // ── load Leaflet ───────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const mapDiv = document.getElementById('np-map');
  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([51.512, -0.122], 15);
  L.tileLayer(ctx.map.tileUrl('streets-v2'), {
    attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom
  }).addTo(map);

  // resize observer
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(mapDiv);
  ctx.onCleanup(() => { ro.disconnect(); map.remove(); });

  // ── state ──────────────────────────────────────────────────────────────────
  let centre     = null;   // { lat, lng }
  let allItems   = [];     // { id, lat, lng, name, cat, dist }
  let markers    = {};     // id -> L.marker
  let circleLayer= null;
  let selectedId = null;
  let rows       = [];     // DOM elements in list order

  // ── haversine ─────────────────────────────────────────────────────────────
  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371000, d2r = Math.PI/180;
    const dLat = (lat2-lat1)*d2r, dLon = (lon2-lon1)*d2r;
    const a = Math.sin(dLat/2)**2 + Math.cos(lat1*d2r)*Math.cos(lat2*d2r)*Math.sin(dLon/2)**2;
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)));
  }

  // ── custom coloured icon ───────────────────────────────────────────────────
  function makeIcon(cat, highlighted) {
    const c = CATS.find(x => x.id === cat);
    const bg = highlighted ? '#fff' : (c?.color || '#999');
    const border = c?.color || '#999';
    return L.divIcon({
      className: '',
      html: `<div style="width:26px;height:26px;border-radius:50%;background:${bg};border:3px solid ${border};display:flex;align-items:center;justify-content:center;font-size:13px;box-shadow:0 1px 4px rgba(0,0,0,.4);transition:background .15s;">${c?.icon||'📍'}</div>`,
      iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -14]
    });
  }

  // ── highlight ─────────────────────────────────────────────────────────────
  function highlight(id) {
    // un-highlight previous
    if (selectedId && markers[selectedId]) {
      const prev = allItems.find(i => i.id === selectedId);
      if (prev) markers[selectedId].setIcon(makeIcon(prev.cat, false));
    }
    document.querySelectorAll('.np-row').forEach(r => r.classList.remove('active'));

    selectedId = id;
    if (!id) return;

    const item = allItems.find(i => i.id === id);
    if (item && markers[id]) {
      markers[id].setIcon(makeIcon(item.cat, true));
      map.panTo([item.lat, item.lng], { animate: true });
    }
    // highlight list row
    const rowEl = document.querySelector(`.np-row[data-id="${id}"]`);
    if (rowEl) {
      rowEl.classList.add('active');
      rowEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  // ── render list ────────────────────────────────────────────────────────────
  function renderList() {
    const visible = allItems.filter(i => activeCats.has(i.cat));
    visible.sort((a, b) => a.dist - b.dist);
    const rowsDiv = document.getElementById('np-rows');

    if (!visible.length) {
      rowsDiv.innerHTML = `<div class="np-status">No results for selected categories</div>`;
      return;
    }

    rowsDiv.innerHTML = visible.map(item => {
      const cat = CATS.find(c => c.id === item.cat);
      return `<div class="np-row${item.id===selectedId?' active':''}" data-id="${item.id}">
        <div class="np-row-icon">${cat?.icon||'📍'}</div>
        <div class="np-row-info">
          <div class="np-row-name" title="${(item.name||'').replace(/"/g,'&quot;')}">${item.name || cat?.label || item.cat}</div>
          <div class="np-row-dist">${item.dist} m · <span style="color:${cat?.color}">${cat?.label}</span></div>
        </div>
      </div>`;
    }).join('');

    rowsDiv.querySelectorAll('.np-row').forEach(row => {
      row.addEventListener('click', () => highlight(row.dataset.id));
    });
  }

  // ── render markers ─────────────────────────────────────────────────────────
  function renderMarkers() {
    // remove old
    Object.values(markers).forEach(m => m.remove());
    markers = {};

    allItems.forEach(item => {
      if (!activeCats.has(item.cat)) return;
      const cat = CATS.find(c => c.id === item.cat);
      const m = L.marker([item.lat, item.lng], { icon: makeIcon(item.cat, item.id===selectedId) })
        .bindPopup(`<b>${item.name || cat?.label}</b><br><span style="color:${cat?.color}">${cat?.icon} ${cat?.label}</span><br>${item.dist} m`)
        .addTo(map);
      m.on('click', () => highlight(item.id));
      markers[item.id] = m;
    });
  }

  // ── update counts ──────────────────────────────────────────────────────────
  function updateCounts() {
    CATS.forEach(c => {
      const n = allItems.filter(i => i.cat === c.id).length;
      const el = document.getElementById(`cnt-${c.id}`);
      if (el) el.textContent = n ? ` ${n}` : '';
    });
  }

  // ── category toggles ───────────────────────────────────────────────────────
  document.getElementById('np-cats').addEventListener('click', e => {
    const el = e.target.closest('.np-cat');
    if (!el) return;
    const id = el.dataset.id;
    const cat = CATS.find(c => c.id === id);
    if (activeCats.has(id)) {
      activeCats.delete(id);
      el.classList.add('off');
      el.style.background = 'transparent';
    } else {
      activeCats.add(id);
      el.classList.remove('off');
      el.style.background = cat.color + '22';
    }
    ctx.setState({ activeCats: [...activeCats] });
    if (selectedId && allItems.find(i => i.id===selectedId && !activeCats.has(i.cat))) {
      highlight(null);
    }
    renderMarkers();
    renderList();
  });

  // ── fetch & display ────────────────────────────────────────────────────────
  async function fetchAndDisplay(lat, lng) {
    centre = { lat, lng };

    // draw / move radius circle
    if (circleLayer) circleLayer.remove();
    circleLayer = L.circle([lat, lng], {
      radius, color: colors.accent, fillColor: colors.accent,
      fillOpacity: 0.06, weight: 2, dashArray: '5,4'
    }).addTo(map);

    // fit map
    map.fitBounds(circleLayer.getBounds(), { padding: [20, 20] });

    // show loading
    document.getElementById('np-rows').innerHTML = '<div class="np-status">Loading…</div>';
    Object.values(markers).forEach(m => m.remove());
    markers = {};
    allItems = [];
    updateCounts();

    // build Overpass QL
    const activeCatList = CATS.filter(c => activeCats.has(c.id));
    if (!activeCatList.length) {
      document.getElementById('np-rows').innerHTML = '<div class="np-status">No categories selected</div>';
      return;
    }

    const unionLines = activeCatList.flatMap(c => [
      `  node[${c.tag}](around:${radius},${lat},${lng});`,
      `  way[${c.tag}](around:${radius},${lat},${lng});`,
      `  relation[${c.tag}](around:${radius},${lat},${lng});`,
    ]).join('\n');

    const ql = `[out:json][timeout:25];\n(\n${unionLines}\n);\nout center 1000;`;

    let res;
    try {
      res = await ctx.data.http({
        url: 'https://overpass-api.de/api/interpreter',
        method: 'POST',
        body: ql,
        headers: { 'content-type': 'text/plain' },
        timeoutMs: 30000,
        cacheSeconds: 3600,
      });
    } catch (err) {
      document.getElementById('np-rows').innerHTML = `<div class="np-status">Overpass error: ${err.message}</div>`;
      return;
    }

    if (res.status !== 200) {
      document.getElementById('np-rows').innerHTML = `<div class="np-status">Overpass returned ${res.status}</div>`;
      return;
    }

    const elements = res.data?.elements || [];

    // tag each element to a category
    allItems = [];
    elements.forEach(el => {
      const elLat = el.lat ?? el.center?.lat;
      const elLng = el.lon ?? el.center?.lon;
      if (elLat == null || elLng == null) return;
      const tags = el.tags || {};

      // find first matching cat
      const cat = CATS.find(c => {
        const [k, v] = c.tag.replace(/"/g,'').split('=');
        return tags[k] === v;
      });
      if (!cat) return;

      const dist = haversine(lat, lng, elLat, elLng);
      if (dist > radius * 1.05) return; // small overpass tolerance

      allItems.push({
        id: String(el.id),
        lat: elLat, lng: elLng,
        name: tags.name || tags['name:en'] || '',
        cat: cat.id,
        dist,
      });
    });

    updateCounts();
    renderMarkers();
    renderList();
  }

  // ── geocode & go ───────────────────────────────────────────────────────────
  async function searchPlace(query) {
    const rowsDiv = document.getElementById('np-rows');
    rowsDiv.innerHTML = '<div class="np-status">Geocoding…</div>';

    let geoRes;
    try {
      geoRes = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&limit=1&addressdetails=1`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300,
      });
    } catch (err) {
      rowsDiv.innerHTML = `<div class="np-status">Geocode error: ${err.message}</div>`;
      return;
    }

    if (geoRes.status !== 200 || !geoRes.data?.length) {
      rowsDiv.innerHTML = `<div class="np-status">Place not found: "${query}"</div>`;
      return;
    }

    const hit = geoRes.data[0];
    const lat = Number(hit.lat);
    const lng = Number(hit.lon);

    place = query;
    ctx.setState({ place, radius, activeCats: [...activeCats] });

    await fetchAndDisplay(lat, lng);
  }

  // ── toolbar events ─────────────────────────────────────────────────────────
  const input    = document.getElementById('np-input');
  const goBtn    = document.getElementById('np-go');
  const radInput = document.getElementById('np-radius');

  goBtn.addEventListener('click', () => {
    const q = input.value.trim();
    if (q) { place = q; searchPlace(q); }
  });

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const q = input.value.trim(); if (q) { place = q; searchPlace(q); } }
  });

  radInput.addEventListener('change', () => {
    const v = parseInt(radInput.value, 10);
    if (v >= 100 && v <= 5000) {
      radius = v;
      ctx.setState({ radius });
      if (centre) fetchAndDisplay(centre.lat, centre.lng);
    }
  });

  // ── initial load ──────────────────────────────────────────────────────────
  await searchPlace(place);
}
