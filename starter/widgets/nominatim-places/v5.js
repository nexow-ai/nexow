export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── helpers ──────────────────────────────────────────── */
  const haversine = (a, b) => {
    const R = 6371, toR = d => d * Math.PI / 180;
    const dLat = toR(b.lat - a.lat), dLon = toR(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 +
              Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  };
  const fmtDist = km => km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;

  /* ── in-memory caches ─────────────────────────────────── */
  const searchCache = new Map();   // query string → result array
  const reverseCache = new Map();  // "lat,lng" → result object

  /* ── persistent storage ───────────────────────────────── */
  const loadPins = async () => {
    const items = await ctx.store.list();
    return items
      .filter(i => i.key.startsWith('pin:'))
      .map(i => i.value)
      .sort((a, b) => a.savedAt - b.savedAt);
  };

  /* ── Leaflet import ───────────────────────────────────── */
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

  /* ── layout ───────────────────────────────────────────── */
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `display:flex;height:100%;overflow:hidden;font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};`;

  // LEFT PANEL
  const panel = document.createElement('div');
  panel.style.cssText = `width:320px;min-width:220px;max-width:380px;display:flex;flex-direction:column;overflow:hidden;border-right:1px solid ${colors.grid};flex-shrink:0;`;
  ctx.mount.appendChild(panel);

  // Search bar
  const searchWrap = document.createElement('div');
  searchWrap.style.cssText = `padding:10px 8px 8px;display:flex;gap:6px;border-bottom:1px solid ${colors.grid};`;
  const searchInput = document.createElement('input');
  searchInput.placeholder = 'Search place or address…';
  searchInput.value = ctx.state.lastQuery || '';
  searchInput.style.cssText = `flex:1;padding:6px 8px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#1a1a2e':colors.background};color:${colors.text};font-size:13px;outline:none;`;
  const searchBtn = document.createElement('button');
  searchBtn.textContent = '🔍';
  searchBtn.style.cssText = `padding:6px 10px;border-radius:6px;border:none;background:${colors.accent};color:#fff;cursor:pointer;font-size:14px;`;
  searchWrap.appendChild(searchInput);
  searchWrap.appendChild(searchBtn);
  panel.appendChild(searchWrap);

  // Status bar
  const statusBar = document.createElement('div');
  statusBar.style.cssText = `padding:4px 10px;font-size:11px;min-height:20px;color:${colors.text};opacity:0.7;`;
  panel.appendChild(statusBar);

  // Results area
  const resultsArea = document.createElement('div');
  resultsArea.style.cssText = `flex:1;overflow-y:auto;`;
  panel.appendChild(resultsArea);

  // Divider label for pins
  const pinHeader = document.createElement('div');
  pinHeader.style.cssText = `padding:6px 10px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${colors.text};opacity:0.5;border-top:1px solid ${colors.grid};`;
  pinHeader.textContent = '📍 Pinned Places';
  panel.appendChild(pinHeader);

  const pinsArea = document.createElement('div');
  pinsArea.style.cssText = `overflow-y:auto;max-height:45%;border-top:none;`;
  panel.appendChild(pinsArea);

  // RIGHT: map
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1;min-width:0;`;
  ctx.mount.appendChild(mapDiv);

  /* ── map setup ───────────────────────────────────────── */
  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
  ctx.onThemeChange(() => {});

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  /* ── marker icons ────────────────────────────────────── */
  const goldIcon = L.icon({
    iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-gold.png',
    iconRetinaUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-gold.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
    iconSize: [25, 41], iconAnchor: [12, 41], popupAnchor: [1, -34], shadowSize: [41, 41],
  });
  const blueIcon = L.icon({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
    iconSize: [25, 41], iconAnchor: [12, 41], popupAnchor: [1, -34], shadowSize: [41, 41],
  });
  const selectedIcon = L.icon({
    iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-red.png',
    iconRetinaUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-red.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
    iconSize: [25, 41], iconAnchor: [12, 41], popupAnchor: [1, -34], shadowSize: [41, 41],
  });

  /* ── state ───────────────────────────────────────────── */
  let pins = [];
  let pinMarkers = {};      // pinId → L.Marker
  let searchMarkers = [];
  let selectedPinId = null;
  let distanceLines = [];
  let clickMarker = null;
  let debounceTimer = null;

  /* ── distance lines ──────────────────────────────────── */
  const clearLines = () => {
    distanceLines.forEach(l => map.removeLayer(l));
    distanceLines = [];
  };

  /* ── draw all pin markers ────────────────────────────── */
  const buildPopup = (pin) => {
    return `<div style="min-width:180px;font-family:system-ui,sans-serif;">
      <b style="font-size:13px;">${pin.name}</b><br>
      <span style="font-size:11px;opacity:.7;">${pin.displayName}</span>
      ${pin.note ? `<div style="margin-top:5px;font-size:12px;border-top:1px solid #ccc;padding-top:4px;">${pin.note}</div>` : ''}
    </div>`;
  };

  const renderPinMarkers = () => {
    // remove old
    Object.values(pinMarkers).forEach(m => map.removeLayer(m));
    pinMarkers = {};
    pins.forEach(pin => {
      const icon = pin.id === selectedPinId ? selectedIcon : goldIcon;
      const m = L.marker([pin.lat, pin.lng], { icon })
        .addTo(map)
        .bindPopup(buildPopup(pin));
      m.on('click', () => selectPin(pin.id));
      pinMarkers[pin.id] = m;
    });
  };

  /* ── select a pin ────────────────────────────────────── */
  const selectPin = (id) => {
    clearLines();
    if (selectedPinId === id) {
      selectedPinId = null;
      renderPinMarkers();
      renderPins();
      return;
    }
    selectedPinId = id;
    renderPinMarkers();
    renderPins();

    const sel = pins.find(p => p.id === id);
    if (!sel) return;
    map.setView([sel.lat, sel.lng], Math.max(map.getZoom(), 10));

    // draw lines to other pins
    const others = pins.filter(p => p.id !== id)
      .map(p => ({ ...p, dist: haversine(sel, p) }))
      .sort((a, b) => a.dist - b.dist);

    others.forEach(other => {
      const line = L.polyline([[sel.lat, sel.lng], [other.lat, other.lng]], {
        color: colors.accent, weight: 1.5, dashArray: '5,5', opacity: 0.7,
      }).addTo(map);
      distanceLines.push(line);
    });
  };

  /* ── pin cards ───────────────────────────────────────── */
  const renderPins = () => {
    pinsArea.innerHTML = '';
    pinHeader.textContent = `📍 Pinned Places (${pins.length})`;
    if (!pins.length) {
      const empty = document.createElement('div');
      empty.style.cssText = `padding:10px;font-size:12px;opacity:.5;text-align:center;`;
      empty.textContent = 'No pins yet. Search or click the map.';
      pinsArea.appendChild(empty);
      return;
    }

    const sel = selectedPinId ? pins.find(p => p.id === selectedPinId) : null;
    const sorted = sel
      ? [...pins].sort((a, b) => {
          if (a.id === sel.id) return -1;
          if (b.id === sel.id) return 1;
          return haversine(sel, a) - haversine(sel, b);
        })
      : pins;

    sorted.forEach(pin => {
      const isSelected = pin.id === selectedPinId;
      const card = document.createElement('div');
      card.style.cssText = `padding:8px 10px;border-bottom:1px solid ${colors.grid};cursor:pointer;
        background:${isSelected ? (dark ? '#1e2a3a' : '#eef4ff') : 'transparent'};
        transition:background .15s;`;
      card.onmouseenter = () => { if (!isSelected) card.style.background = dark ? '#1a1a1a' : '#f8f8f8'; };
      card.onmouseleave = () => { if (!isSelected) card.style.background = 'transparent'; };

      const dist = sel && !isSelected ? haversine(sel, pin) : null;

      let distHtml = '';
      if (dist !== null) {
        distHtml = `<span style="font-size:11px;font-weight:700;color:${colors.accent};margin-left:6px;">↔ ${fmtDist(dist)}</span>`;
      }

      card.innerHTML = `
        <div style="display:flex;align-items:flex-start;gap:4px;">
          <div style="flex:1;min-width:0;">
            <div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              ${pin.name}${distHtml}
            </div>
            <div style="font-size:11px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${pin.displayName}</div>
            ${pin.note ? `<div style="font-size:11px;margin-top:3px;opacity:.8;font-style:italic;">${pin.note}</div>` : ''}
          </div>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button class="editBtn" title="Edit note" style="background:none;border:none;cursor:pointer;font-size:13px;padding:2px;">✏️</button>
            <button class="delBtn" title="Remove pin" style="background:none;border:none;cursor:pointer;font-size:13px;padding:2px;">✕</button>
          </div>
        </div>`;

      // note editor
      let editorEl = null;
      card.querySelector('.editBtn').onclick = (e) => {
        e.stopPropagation();
        if (editorEl) { editorEl.remove(); editorEl = null; return; }
        editorEl = document.createElement('div');
        editorEl.style.cssText = `margin-top:6px;`;
        const ta = document.createElement('textarea');
        ta.value = pin.note || '';
        ta.placeholder = 'Add a note…';
        ta.style.cssText = `width:100%;box-sizing:border-box;padding:5px;border-radius:5px;border:1px solid ${colors.grid};background:${dark?'#1a1a2e':colors.background};color:${colors.text};font-size:12px;resize:vertical;min-height:56px;`;
        const row = document.createElement('div');
        row.style.cssText = `display:flex;gap:4px;margin-top:4px;`;
        const saveBtn = document.createElement('button');
        saveBtn.textContent = 'Save';
        saveBtn.style.cssText = `flex:1;padding:4px;border-radius:5px;border:none;background:${colors.accent};color:#fff;cursor:pointer;font-size:12px;`;
        const cancelBtn = document.createElement('button');
        cancelBtn.textContent = 'Cancel';
        cancelBtn.style.cssText = `flex:1;padding:4px;border-radius:5px;border:1px solid ${colors.grid};background:transparent;color:${colors.text};cursor:pointer;font-size:12px;`;
        row.appendChild(saveBtn);
        row.appendChild(cancelBtn);
        editorEl.appendChild(ta);
        editorEl.appendChild(row);
        card.appendChild(editorEl);

        saveBtn.onclick = async (e2) => {
          e2.stopPropagation();
          pin.note = ta.value.trim();
          await ctx.store.put('pin:' + pin.id, pin);
          editorEl.remove(); editorEl = null;
          renderPins();
          if (pinMarkers[pin.id]) pinMarkers[pin.id].setPopupContent(buildPopup(pin));
        };
        cancelBtn.onclick = (e2) => { e2.stopPropagation(); editorEl.remove(); editorEl = null; };
      };

      card.querySelector('.delBtn').onclick = async (e) => {
        e.stopPropagation();
        await ctx.store.delete('pin:' + pin.id);
        if (pinMarkers[pin.id]) map.removeLayer(pinMarkers[pin.id]);
        delete pinMarkers[pin.id];
        if (selectedPinId === pin.id) { selectedPinId = null; clearLines(); }
        pins = pins.filter(p => p.id !== pin.id);
        renderPins();
      };

      card.onclick = () => selectPin(pin.id);
      pinsArea.appendChild(card);
    });
  };

  /* ── add a pin ───────────────────────────────────────── */
  const addPin = async (lat, lng, name, displayName) => {
    const id = crypto.randomUUID();
    const pin = { id, lat, lng, name, displayName, note: '', savedAt: Date.now() };
    await ctx.store.put('pin:' + id, pin);
    pins.push(pin);
    renderPinMarkers();
    renderPins();
    map.setView([lat, lng], Math.max(map.getZoom(), 12));
    return pin;
  };

  /* ── search ──────────────────────────────────────────── */
  const setStatus = (msg, isError) => {
    statusBar.textContent = msg;
    statusBar.style.color = isError ? '#e55' : (dark ? '#aaa' : '#555');
  };

  const doSearch = async (q) => {
    q = q.trim();
    if (!q) return;
    ctx.setState({ lastQuery: q });
    setStatus('Searching…');
    searchMarkers.forEach(m => map.removeLayer(m));
    searchMarkers = [];
    resultsArea.innerHTML = '';

    let results;
    if (searchCache.has(q)) {
      results = searchCache.get(q);
      setStatus(`${results.length} result${results.length !== 1 ? 's' : ''} (cached)`);
    } else {
      const res = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=8&addressdetails=1`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300,
      });
      if (res.status === 429) {
        setStatus('Rate-limited by Nominatim — please wait a moment and try again.', true);
        return;
      }
      if (res.status !== 200) {
        setStatus(`Search failed (HTTP ${res.status}).`, true);
        return;
      }
      results = Array.isArray(res.data) ? res.data : [];
      searchCache.set(q, results);
    }

    if (!results.length) {
      setStatus('No results found.');
      resultsArea.innerHTML = `<div style="padding:16px;text-align:center;font-size:13px;opacity:.6;">No places matched "${q}"</div>`;
      return;
    }

    setStatus(`${results.length} result${results.length !== 1 ? 's' : ''}`);
    const bounds = [];

    results.forEach((hit, i) => {
      const lat = Number(hit.lat), lng = Number(hit.lon);
      bounds.push([lat, lng]);

      const m = L.marker([lat, lng], { icon: blueIcon }).addTo(map)
        .bindPopup(`<b>${hit.name || hit.display_name}</b><br><span style="font-size:11px">${hit.display_name}</span>`);
      searchMarkers.push(m);

      const card = document.createElement('div');
      card.style.cssText = `padding:8px 10px;border-bottom:1px solid ${colors.grid};cursor:pointer;transition:background .15s;`;
      card.onmouseenter = () => card.style.background = dark ? '#1a1a1a' : '#f5f5f5';
      card.onmouseleave = () => card.style.background = 'transparent';

      const isPinned = pins.some(p => Math.abs(p.lat - lat) < 1e-5 && Math.abs(p.lng - lng) < 1e-5);

      card.innerHTML = `
        <div style="display:flex;align-items:flex-start;gap:6px;">
          <span style="font-size:11px;font-weight:700;background:${colors.accent};color:#fff;border-radius:50%;width:18px;height:18px;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:2px;">${i + 1}</span>
          <div style="flex:1;min-width:0;">
            <div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${hit.name || hit.display_name}</div>
            <div style="font-size:11px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${hit.display_name}</div>
            <div style="margin-top:2px;"><span style="font-size:10px;padding:1px 5px;border-radius:8px;background:${dark?'#333':'#eee'};color:${colors.text};">${hit.category} / ${hit.type}</span></div>
          </div>
          <button class="pinBtn" title="Pin this place" style="background:none;border:none;cursor:pointer;font-size:16px;padding:2px 4px;">${isPinned ? '📍' : '＋'}</button>
        </div>`;

      const pinBtn = card.querySelector('.pinBtn');
      pinBtn.onclick = async (e) => {
        e.stopPropagation();
        await addPin(lat, lng, hit.name || hit.display_name, hit.display_name);
        pinBtn.textContent = '📍';
        pinBtn.style.opacity = '.4';
      };

      card.onclick = () => {
        map.setView([lat, lng], 14);
        m.openPopup();
      };
      resultsArea.appendChild(card);
    });

    if (bounds.length > 1) map.fitBounds(bounds, { padding: [30, 30] });
    else if (bounds.length === 1) map.setView(bounds[0], 13);
  };

  /* ── debounced search trigger ────────────────────────── */
  const triggerSearch = (q) => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => doSearch(q), 500);
  };

  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { clearTimeout(debounceTimer); doSearch(searchInput.value); }
    else triggerSearch(searchInput.value + e.key);
  });
  searchBtn.onclick = () => { clearTimeout(debounceTimer); doSearch(searchInput.value); };

  /* ── reverse geocode on map click ────────────────────── */
  map.on('click', async (e) => {
    const { lat, lng } = e.latlng;
    const cacheKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;

    if (clickMarker) map.removeLayer(clickMarker);
    clickMarker = L.circleMarker([lat, lng], { radius: 8, color: colors.accent, fillColor: colors.accent, fillOpacity: 0.4 }).addTo(map);
    clickMarker.bindPopup('Looking up…').openPopup();

    let hit;
    if (reverseCache.has(cacheKey)) {
      hit = reverseCache.get(cacheKey);
    } else {
      const res = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=jsonv2`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300,
      });

      if (res.status === 429) {
        clickMarker.setPopupContent('Rate-limited — please wait and try again.');
        return;
      }
      if (res.status !== 200 || !res.data || res.data.error) {
        clickMarker.setPopupContent(res.data?.error || 'No address found here.');
        return;
      }
      hit = res.data;
      reverseCache.set(cacheKey, hit);
    }

    const name = hit.name || hit.address?.road || hit.display_name;
    const alreadyPinned = pins.some(p => Math.abs(p.lat - lat) < 1e-4 && Math.abs(p.lng - lng) < 1e-4);

    const popupEl = document.createElement('div');
    popupEl.style.cssText = 'min-width:200px;font-family:system-ui,sans-serif;font-size:13px;';
    popupEl.innerHTML = `<b>${name}</b><br><span style="font-size:11px;opacity:.7;">${hit.display_name}</span>`;

    if (!alreadyPinned) {
      const pb = document.createElement('button');
      pb.textContent = '📍 Pin this place';
      pb.style.cssText = `margin-top:8px;width:100%;padding:5px;border-radius:5px;border:none;background:${colors.accent};color:#fff;cursor:pointer;font-size:12px;`;
      pb.onclick = async () => {
        await addPin(lat, lng, name, hit.display_name);
        map.closePopup();
        if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; }
      };
      popupEl.appendChild(pb);
    } else {
      const note = document.createElement('div');
      note.style.cssText = 'margin-top:6px;font-size:11px;opacity:.6;';
      note.textContent = 'Already pinned';
      popupEl.appendChild(note);
    }

    clickMarker.setPopupContent(popupEl).openPopup();
  });

  /* ── load saved pins and boot ────────────────────────── */
  pins = await loadPins();
  renderPinMarkers();
  renderPins();

  if (pins.length > 1) {
    const lls = pins.map(p => [p.lat, p.lng]);
    map.fitBounds(lls, { padding: [40, 40] });
  } else if (pins.length === 1) {
    map.setView([pins[0].lat, pins[0].lng], 10);
  }

  ctx.onCleanup(() => {
    clearTimeout(debounceTimer);
    map.remove();
    link.remove();
  });

  // run last search if any
  if (ctx.state.lastQuery) {
    doSearch(ctx.state.lastQuery);
  }
}
