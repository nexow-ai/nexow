
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── CDN imports ─────────────────────────────────────────────────────────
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

  // ── Example pins ────────────────────────────────────────────────────────
  const EXAMPLE_KEY = '__examples_inserted__';
  const EXAMPLES = [
    { id: 'ex-1', lat: 48.8584, lng: 2.2945,  name: 'Eiffel Tower',         address: 'Champ de Mars, Paris, France',         note: 'Example pin — iconic iron lattice tower built 1889.' },
    { id: 'ex-2', lat: 27.1751, lng: 78.0421,  name: 'Taj Mahal',            address: 'Dharmapuri, Agra, Uttar Pradesh, India', note: 'Example pin — Mughal mausoleum of white marble.' },
    { id: 'ex-3', lat: -13.1631, lng: -72.5450, name: 'Machu Picchu',         address: 'Cusco Region, Peru',                  note: 'Example pin — 15th-century Inca citadel in the Andes.' },
    { id: 'ex-4', lat: 40.6892, lng: -74.0445, name: 'Statue of Liberty',    address: 'Liberty Island, New York, USA',        note: 'Example pin — colossal neoclassical sculpture, gift from France.' },
  ];

  // ── Durable store helpers ────────────────────────────────────────────────
  async function loadPins() {
    const items = await ctx.store.list();
    return items
      .filter(i => i.key.startsWith('pin:'))
      .map(i => i.value)
      .sort((a, b) => (b.pinnedAt || 0) - (a.pinnedAt || 0));
  }

  async function savePin(pin) {
    await ctx.store.put('pin:' + pin.id, pin);
  }

  async function deletePin(id) {
    await ctx.store.delete('pin:' + id);
  }

  async function loadExamplesFlag() {
    return await ctx.store.get(EXAMPLE_KEY);
  }

  async function setExamplesFlag() {
    await ctx.store.put(EXAMPLE_KEY, { inserted: true });
  }

  async function clearExamplesFlag() {
    await ctx.store.delete(EXAMPLE_KEY);
  }

  // ── State ────────────────────────────────────────────────────────────────
  let pins = [];
  let searchResults = [];
  let selectedPinId = null;
  let editingNoteId = null;
  let debounceTimer = null;
  let queryCache = {};
  let reverseCache = {};
  let clickMarker = null;
  let distanceLines = [];
  let pinMarkers = {};    // id -> L.marker
  let hasUserPins = false;
  let examplesVisible = false;

  // ── Layout ───────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;height:100%;overflow:hidden;background:${colors.background};color:${colors.text};font-family:sans-serif;`;

  const panel = document.createElement('div');
  panel.style.cssText = `width:300px;min-width:260px;max-width:340px;display:flex;flex-direction:column;border-right:1px solid ${colors.grid};overflow:hidden;flex-shrink:0;`;

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1;position:relative;`;

  ctx.mount.appendChild(panel);
  ctx.mount.appendChild(mapDiv);

  // Search bar
  const searchWrap = document.createElement('div');
  searchWrap.style.cssText = `padding:10px 10px 6px;display:flex;gap:6px;flex-shrink:0;`;

  const input = document.createElement('input');
  input.placeholder = 'Search place or address…';
  input.style.cssText = `flex:1;padding:7px 10px;border-radius:8px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:13px;outline:none;`;

  const searchBtn = document.createElement('button');
  searchBtn.textContent = '🔍';
  searchBtn.style.cssText = `padding:7px 10px;border-radius:8px;border:1px solid ${colors.grid};background:${colors.accent};color:#fff;cursor:pointer;font-size:14px;`;

  searchWrap.appendChild(input);
  searchWrap.appendChild(searchBtn);

  const statusBar = document.createElement('div');
  statusBar.style.cssText = `padding:0 12px 6px;font-size:11px;color:${colors.text};opacity:0.6;min-height:18px;flex-shrink:0;`;

  const resultsBox = document.createElement('div');
  resultsBox.style.cssText = `overflow-y:auto;flex-shrink:0;max-height:220px;border-bottom:1px solid ${colors.grid};`;

  const pinsHeader = document.createElement('div');
  pinsHeader.style.cssText = `display:flex;align-items:center;justify-content:space-between;padding:8px 12px 4px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;opacity:.6;flex-shrink:0;`;

  const pinsLabel = document.createElement('span');
  pinsLabel.textContent = 'Pinned Places';
  const clearExBtn = document.createElement('button');
  clearExBtn.title = 'Clear example pins';
  clearExBtn.style.cssText = `background:none;border:1px solid ${colors.grid};border-radius:5px;padding:2px 7px;font-size:10px;color:${colors.text};cursor:pointer;opacity:.7;display:none;`;
  clearExBtn.textContent = 'Clear examples';
  pinsHeader.appendChild(pinsLabel);
  pinsHeader.appendChild(clearExBtn);

  const pinsList = document.createElement('div');
  pinsList.style.cssText = `overflow-y:auto;flex:1;`;

  panel.appendChild(searchWrap);
  panel.appendChild(statusBar);
  panel.appendChild(resultsBox);
  panel.appendChild(pinsHeader);
  panel.appendChild(pinsList);

  // ── Map ──────────────────────────────────────────────────────────────────
  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);

  ctx.onThemeChange(() => {
    // tile layer doesn't need update for dataviz but streets auto-themes
  });

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── Icons ────────────────────────────────────────────────────────────────
  function pinIcon(selected, example) {
    const color = example ? '#aaa' : selected ? ctx.theme.colors.accent : '#e05';
    return L.divIcon({
      className: '',
      html: `<div style="width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
        <svg width="22" height="30" viewBox="0 0 22 30" fill="none" xmlns="http://www.w3.org/2000/svg">
          <ellipse cx="11" cy="29" rx="5" ry="2" fill="rgba(0,0,0,0.18)"/>
          <path d="M11 1C6.03 1 2 5.03 2 10c0 6.5 9 19 9 19s9-12.5 9-19c0-4.97-4.03-9-9-9z" fill="${color}" stroke="#fff" stroke-width="1.5"/>
          <circle cx="11" cy="10" r="3.5" fill="#fff" opacity="0.85"/>
        </svg>
      </div>`,
      iconSize: [28, 30],
      iconAnchor: [14, 30],
      popupAnchor: [0, -30],
    });
  }

  function searchResultIcon(n) {
    return L.divIcon({
      className: '',
      html: `<div style="width:24px;height:24px;border-radius:50%;background:${ctx.theme.colors.accent};color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.3)">${n}</div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      popupAnchor: [0, -14],
    });
  }

  // ── Search result markers ────────────────────────────────────────────────
  let resultMarkers = [];
  function clearResultMarkers() {
    resultMarkers.forEach(m => map.removeLayer(m));
    resultMarkers = [];
  }

  // ── Distance lines ───────────────────────────────────────────────────────
  function clearDistanceLines() {
    distanceLines.forEach(l => map.removeLayer(l));
    distanceLines = [];
  }

  function haversine(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function fmtDist(km) {
    if (km < 1) return Math.round(km * 1000) + ' m';
    if (km < 10) return km.toFixed(1) + ' km';
    return Math.round(km) + ' km';
  }

  // ── Render pin card ──────────────────────────────────────────────────────
  function buildPinCard(pin, distInfo) {
    const isSelected = pin.id === selectedPinId;
    const isEditing = pin.id === editingNoteId;
    const isExample = !!pin.example;

    const card = document.createElement('div');
    card.style.cssText = `padding:9px 12px;border-bottom:1px solid ${colors.grid};cursor:pointer;background:${isSelected ? (dark ? '#2a2a3a' : '#f0f0ff') : 'transparent'};transition:background .15s;`;
    card.addEventListener('mouseenter', () => { if (!isSelected) card.style.background = dark ? '#1e1e2e' : '#f8f8ff'; });
    card.addEventListener('mouseleave', () => { if (!isSelected) card.style.background = 'transparent'; });

    const row1 = document.createElement('div');
    row1.style.cssText = `display:flex;align-items:flex-start;gap:6px;`;

    const nameSpan = document.createElement('span');
    nameSpan.style.cssText = `font-size:13px;font-weight:600;flex:1;line-height:1.3;word-break:break-word;`;
    nameSpan.textContent = pin.name;
    if (isExample) {
      const badge = document.createElement('span');
      badge.textContent = 'example';
      badge.style.cssText = `font-size:9px;font-weight:700;background:#888;color:#fff;border-radius:4px;padding:1px 4px;margin-left:4px;vertical-align:middle;text-transform:uppercase;`;
      nameSpan.appendChild(badge);
    }

    const removeBtn = document.createElement('button');
    removeBtn.textContent = '✕';
    removeBtn.title = 'Remove pin';
    removeBtn.style.cssText = `background:none;border:none;color:${colors.text};opacity:.4;cursor:pointer;font-size:13px;padding:0 2px;flex-shrink:0;line-height:1;`;
    removeBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deletePin(pin.id);
      if (!pin.example) {
        // check if still user pins remain
        const remaining = pins.filter(p => !p.example && p.id !== pin.id);
        if (remaining.length === 0) hasUserPins = false;
      }
      await refreshPins(selectedPinId === pin.id ? null : selectedPinId);
    });

    row1.appendChild(nameSpan);
    row1.appendChild(removeBtn);

    const addrSpan = document.createElement('div');
    addrSpan.style.cssText = `font-size:11px;opacity:.6;margin-top:2px;line-height:1.35;`;
    addrSpan.textContent = pin.address;

    const coordSpan = document.createElement('div');
    coordSpan.style.cssText = `font-size:10px;opacity:.4;margin-top:2px;font-family:monospace;`;
    coordSpan.textContent = `${Number(pin.lat).toFixed(4)}, ${Number(pin.lng).toFixed(4)}`;

    card.appendChild(row1);
    card.appendChild(addrSpan);
    card.appendChild(coordSpan);

    // Distance badge
    if (distInfo) {
      const distBadge = document.createElement('div');
      distBadge.style.cssText = `margin-top:4px;font-size:11px;font-weight:600;color:${colors.accent};`;
      distBadge.textContent = `📏 ${fmtDist(distInfo.km)} away`;
      card.appendChild(distBadge);
    }

    // Note area
    const noteWrap = document.createElement('div');
    noteWrap.style.cssText = `margin-top:5px;`;

    if (isEditing) {
      const ta = document.createElement('textarea');
      ta.value = pin.note || '';
      ta.rows = 3;
      ta.style.cssText = `width:100%;box-sizing:border-box;background:${colors.background};color:${colors.text};border:1px solid ${colors.accent};border-radius:6px;padding:5px 7px;font-size:12px;resize:vertical;font-family:sans-serif;`;
      ta.addEventListener('click', e => e.stopPropagation());
      ta.addEventListener('keydown', e => e.stopPropagation());

      const btnRow = document.createElement('div');
      btnRow.style.cssText = `display:flex;gap:6px;margin-top:4px;`;

      const saveBtn = document.createElement('button');
      saveBtn.textContent = 'Save';
      saveBtn.style.cssText = `padding:3px 10px;border-radius:5px;border:none;background:${colors.accent};color:#fff;cursor:pointer;font-size:11px;`;
      saveBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const updated = { ...pin, note: ta.value.trim() };
        await savePin(updated);
        editingNoteId = null;
        await refreshPins(selectedPinId);
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.textContent = 'Cancel';
      cancelBtn.style.cssText = `padding:3px 10px;border-radius:5px;border:1px solid ${colors.grid};background:transparent;color:${colors.text};cursor:pointer;font-size:11px;`;
      cancelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        editingNoteId = null;
        renderPins();
      });

      btnRow.appendChild(saveBtn);
      btnRow.appendChild(cancelBtn);
      noteWrap.appendChild(ta);
      noteWrap.appendChild(btnRow);
      setTimeout(() => ta.focus(), 50);
    } else {
      const noteText = document.createElement('div');
      noteText.style.cssText = `font-size:11px;opacity:.7;line-height:1.4;white-space:pre-wrap;word-break:break-word;`;
      noteText.textContent = pin.note || '';

      const editBtn = document.createElement('button');
      editBtn.textContent = pin.note ? '✏️ Edit note' : '✏️ Add note';
      editBtn.style.cssText = `background:none;border:none;color:${colors.accent};cursor:pointer;font-size:11px;padding:2px 0;margin-top:2px;`;
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        editingNoteId = pin.id;
        renderPins();
      });

      noteWrap.appendChild(noteText);
      noteWrap.appendChild(editBtn);
    }

    card.appendChild(noteWrap);

    card.addEventListener('click', () => {
      if (isSelected) {
        selectedPinId = null;
      } else {
        selectedPinId = pin.id;
        map.setView([pin.lat, pin.lng], 13);
        pinMarkers[pin.id]?.openPopup();
      }
      renderPins();
      drawDistanceLines();
    });

    return card;
  }

  // ── Render pins panel ────────────────────────────────────────────────────
  function renderPins() {
    pinsList.innerHTML = '';

    if (pins.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = `padding:18px 14px;font-size:13px;opacity:.5;text-align:center;line-height:1.5;`;
      empty.textContent = 'No pins yet.\nSearch for a place or click the map to pin it.';
      pinsList.appendChild(empty);
      return;
    }

    const selPin = pins.find(p => p.id === selectedPinId);
    const others = selPin ? pins.filter(p => p.id !== selectedPinId) : [];
    const withDist = others.map(p => ({ pin: p, km: haversine(selPin.lat, selPin.lng, p.lat, p.lng) }))
      .sort((a, b) => a.km - b.km);

    for (const p of pins) {
      const di = selPin && p.id !== selectedPinId ? withDist.find(x => x.pin.id === p.id) : null;
      pinsList.appendChild(buildPinCard(p, di || null));
    }
  }

  // ── Draw distance lines ──────────────────────────────────────────────────
  function drawDistanceLines() {
    clearDistanceLines();
    const selPin = pins.find(p => p.id === selectedPinId);
    if (!selPin) return;
    for (const p of pins) {
      if (p.id === selPin.id) continue;
      const line = L.polyline([[selPin.lat, selPin.lng], [p.lat, p.lng]], {
        color: ctx.theme.colors.accent,
        weight: 1.5,
        opacity: 0.55,
        dashArray: '5 6',
      });
      line.addTo(map);
      distanceLines.push(line);
    }
  }

  // ── Pin markers ──────────────────────────────────────────────────────────
  function refreshPinMarkers() {
    // Remove stale markers
    for (const [id, m] of Object.entries(pinMarkers)) {
      if (!pins.find(p => p.id === id)) {
        map.removeLayer(m);
        delete pinMarkers[id];
      }
    }
    // Add / update
    for (const pin of pins) {
      const isSelected = pin.id === selectedPinId;
      if (pinMarkers[pin.id]) {
        pinMarkers[pin.id].setIcon(pinIcon(isSelected, pin.example));
      } else {
        const m = L.marker([pin.lat, pin.lng], { icon: pinIcon(isSelected, pin.example) }).addTo(map);
        m.bindPopup(() => {
          const km = (() => {
            const sel = pins.find(p => p.id === selectedPinId);
            if (!sel || sel.id === pin.id) return null;
            return haversine(sel.lat, sel.lng, pin.lat, pin.lng);
          })();
          return `<div style="min-width:180px;max-width:240px;">
            <b style="font-size:13px;">${pin.name}</b><br>
            <span style="font-size:11px;opacity:.7;">${pin.address}</span>
            ${pin.note ? `<div style="font-size:11px;margin-top:4px;opacity:.8;">${pin.note}</div>` : ''}
            ${km !== null ? `<div style="font-size:11px;margin-top:4px;color:${ctx.theme.colors.accent};font-weight:600;">📏 ${fmtDist(km)} from selected</div>` : ''}
          </div>`;
        });
        m.on('click', () => {
          selectedPinId = selectedPinId === pin.id ? null : pin.id;
          refreshPinMarkers();
          renderPins();
          drawDistanceLines();
        });
        pinMarkers[pin.id] = m;
      }
    }
  }

  // ── Full refresh ─────────────────────────────────────────────────────────
  async function refreshPins(keepSelected) {
    pins = await loadPins();
    hasUserPins = pins.some(p => !p.example);
    examplesVisible = pins.some(p => p.example);
    clearExBtn.style.display = examplesVisible ? 'inline-block' : 'none';
    selectedPinId = keepSelected && pins.find(p => p.id === keepSelected) ? keepSelected : null;
    refreshPinMarkers();
    renderPins();
    drawDistanceLines();
  }

  // ── Fit map to pins ──────────────────────────────────────────────────────
  function fitToPins() {
    if (pins.length === 0) return;
    const bounds = L.latLngBounds(pins.map(p => [p.lat, p.lng]));
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 10 });
  }

  // ── Seed examples if first install ──────────────────────────────────────
  async function maybeSeedExamples() {
    const flag = await loadExamplesFlag();
    if (flag) return; // already seeded (or cleared)
    for (const ex of EXAMPLES) {
      await savePin({ ...ex, pinnedAt: Date.now(), example: true });
    }
    await setExamplesFlag();
  }

  // ── Clear examples ───────────────────────────────────────────────────────
  clearExBtn.addEventListener('click', async () => {
    for (const p of pins.filter(p => p.example)) {
      await deletePin(p.id);
    }
    await setExamplesFlag(); // keep flag so they don't re-appear
    await refreshPins(null);
    if (pins.length > 0) fitToPins(); else map.setView([20, 0], 2);
  });

  // ── Nominatim search ─────────────────────────────────────────────────────
  function setStatus(msg, error) {
    statusBar.textContent = msg;
    statusBar.style.color = error ? '#e44' : colors.text;
    statusBar.style.opacity = error ? '1' : '0.6';
  }

  async function doSearch(q) {
    if (!q.trim()) return;
    const cacheKey = q.trim().toLowerCase();
    if (queryCache[cacheKey]) {
      showResults(queryCache[cacheKey], q);
      return;
    }
    setStatus('Searching…');
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&addressdetails=1&limit=8`;
    const res = await ctx.data.http({ url, cacheSeconds: 60, headers: { 'Accept-Language': 'en' } });
    if (res.status === 429) {
      setStatus('Rate limited — please wait a moment.', true);
      clearResultMarkers();
      return;
    }
    if (res.status !== 200) {
      setStatus(`Search error (${res.status})`, true);
      clearResultMarkers();
      return;
    }
    const data = Array.isArray(res.data) ? res.data : [];
    queryCache[cacheKey] = data;
    showResults(data, q);
  }

  function showResults(data, q) {
    clearResultMarkers();
    resultsBox.innerHTML = '';
    searchResults = data;

    if (data.length === 0) {
      setStatus(`No results for "${q}".`);
      return;
    }
    setStatus(`${data.length} result${data.length > 1 ? 's' : ''} for "${q}"`);

    const bounds = [];
    data.forEach((place, i) => {
      const lat = parseFloat(place.lat);
      const lng = parseFloat(place.lon);
      bounds.push([lat, lng]);

      const m = L.marker([lat, lng], { icon: searchResultIcon(i + 1) }).addTo(map);
      m.bindPopup(`<b>${place.display_name.split(',')[0]}</b><br><span style="font-size:11px;">${place.display_name}</span>`).openPopup();
      resultMarkers.push(m);

      const card = document.createElement('div');
      card.style.cssText = `display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-bottom:1px solid ${colors.grid};cursor:pointer;`;
      card.addEventListener('mouseenter', () => card.style.background = dark ? '#1e1e2e' : '#f5f5ff');
      card.addEventListener('mouseleave', () => card.style.background = 'transparent');

      const num = document.createElement('span');
      num.style.cssText = `min-width:20px;height:20px;border-radius:50%;background:${colors.accent};color:#fff;font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:1px;`;
      num.textContent = i + 1;

      const info = document.createElement('div');
      info.style.cssText = `flex:1;min-width:0;`;
      const name = place.display_name.split(',')[0];
      const rest = place.display_name.split(',').slice(1).join(',').trim();
      const typePill = `<span style="background:${colors.grid};padding:1px 6px;border-radius:4px;font-size:10px;">${place.type || place.class}</span>`;
      info.innerHTML = `<div style="font-size:13px;font-weight:600;">${name} ${typePill}</div>
        <div style="font-size:11px;opacity:.6;margin-top:2px;line-height:1.3;">${rest}</div>`;

      const pinBtn = document.createElement('button');
      const alreadyPinned = pins.some(p => p.id === 'search-' + place.place_id);
      pinBtn.textContent = alreadyPinned ? '📍' : '＋';
      pinBtn.title = alreadyPinned ? 'Already pinned' : 'Pin this place';
      pinBtn.style.cssText = `background:none;border:1px solid ${colors.grid};border-radius:6px;padding:3px 7px;font-size:13px;cursor:pointer;color:${colors.text};flex-shrink:0;`;
      pinBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (alreadyPinned) return;
        const pin = {
          id: 'search-' + place.place_id,
          lat: parseFloat(place.lat),
          lng: parseFloat(place.lon),
          name: place.display_name.split(',')[0],
          address: place.display_name,
          note: '',
          pinnedAt: Date.now(),
          example: false,
        };
        await savePin(pin);
        hasUserPins = true;
        pinBtn.textContent = '📍';
        await refreshPins(pin.id);
      });

      card.appendChild(num);
      card.appendChild(info);
      card.appendChild(pinBtn);
      card.addEventListener('click', () => {
        map.setView([lat, lng], 15);
        m.openPopup();
      });
      resultsBox.appendChild(card);
    });

    if (bounds.length) map.fitBounds(L.latLngBounds(bounds), { padding: [40, 40], maxZoom: 14 });
  }

  // ── Search wiring ────────────────────────────────────────────────────────
  const triggerSearch = () => {
    const q = input.value.trim();
    if (!q) return;
    clearTimeout(debounceTimer);
    doSearch(q);
  };

  searchBtn.addEventListener('click', triggerSearch);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); triggerSearch(); return; }
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { const q = input.value.trim(); if (q) doSearch(q); }, 600);
  });
  ctx.onCleanup(() => clearTimeout(debounceTimer));

  // ── Map click → reverse geocode ──────────────────────────────────────────
  map.on('click', async (e) => {
    const { lat, lng } = e.latlng;
    if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; }

    const cacheKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;
    let place = reverseCache[cacheKey];

    if (!place) {
      const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=jsonv2&addressdetails=1`;
      const res = await ctx.data.http({ url, cacheSeconds: 300, headers: { 'Accept-Language': 'en' } });
      if (res.status === 429) { setStatus('Rate limited — please wait a moment.', true); return; }
      if (res.status !== 200 || !res.data || res.data.error) {
        setStatus('No place found at that point.');
        return;
      }
      place = res.data;
      reverseCache[cacheKey] = place;
    }

    const name = place.name || place.display_name?.split(',')[0] || 'Unknown place';
    const address = place.display_name || '';
    const pinId = 'map-' + place.place_id;
    const alreadyPinned = pins.some(p => p.id === pinId);

    clickMarker = L.marker([lat, lng], {
      icon: L.divIcon({
        className: '',
        html: `<div style="width:20px;height:20px;border-radius:50%;background:${colors.accent};border:3px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.4);"></div>`,
        iconSize: [20, 20], iconAnchor: [10, 10], popupAnchor: [0, -12],
      })
    }).addTo(map);

    const container = document.createElement('div');
    container.style.cssText = `min-width:180px;max-width:240px;font-family:sans-serif;`;
    container.innerHTML = `<b style="font-size:13px;">${name}</b><br><span style="font-size:11px;opacity:.7;">${address}</span>`;

    const btn = document.createElement('button');
    btn.textContent = alreadyPinned ? '📍 Already pinned' : '📍 Pin this place';
    btn.style.cssText = `margin-top:8px;width:100%;padding:5px;border-radius:6px;border:none;background:${alreadyPinned ? colors.grid : colors.accent};color:${alreadyPinned ? colors.text : '#fff'};cursor:${alreadyPinned ? 'default' : 'pointer'};font-size:12px;font-weight:600;`;
    btn.addEventListener('click', async () => {
      if (alreadyPinned) return;
      const pin = { id: pinId, lat, lng, name, address, note: '', pinnedAt: Date.now(), example: false };
      await savePin(pin);
      hasUserPins = true;
      btn.textContent = '📍 Pinned!';
      btn.style.background = colors.grid;
      btn.style.color = colors.text;
      btn.style.cursor = 'default';
      if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; }
      await refreshPins(pin.id);
    });

    container.appendChild(btn);
    clickMarker.bindPopup(container).openPopup();
    setStatus(`Reverse geocoded: ${name}`);
  });

  // ── Restore last search from state ───────────────────────────────────────
  if (ctx.state.lastQuery) {
    input.value = ctx.state.lastQuery;
  }
  input.addEventListener('input', () => ctx.setState({ lastQuery: input.value }));

  // ── Boot sequence ────────────────────────────────────────────────────────
  await maybeSeedExamples();
  await refreshPins(null);
  if (pins.length > 0) {
    fitToPins();
  }
  setStatus('Search above, or click the map to pin a place.');
}
