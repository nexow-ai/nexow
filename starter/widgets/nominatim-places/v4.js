
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Styles ──────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body, html { height: 100%; }
    #root {
      display: flex; height: 100%; width: 100%;
      font-family: system-ui, sans-serif;
      background: ${colors.background}; color: ${colors.text};
      overflow: hidden;
    }
    #sidebar {
      width: 320px; min-width: 320px; display: flex; flex-direction: column;
      border-right: 1px solid ${colors.grid}; overflow: hidden;
    }
    #search-area {
      padding: 10px; border-bottom: 1px solid ${colors.grid};
      display: flex; gap: 6px;
    }
    #search-input {
      flex: 1; padding: 7px 10px; border-radius: 6px;
      border: 1px solid ${colors.grid}; background: ${colors.background};
      color: ${colors.text}; font-size: 13px; outline: none;
    }
    #search-btn {
      padding: 7px 12px; border-radius: 6px; border: none;
      background: ${colors.accent}; color: #fff; cursor: pointer; font-size: 13px;
    }
    #results-list {
      flex: 1; overflow-y: auto; padding: 8px;
    }
    .result-item {
      padding: 8px 10px; border-radius: 8px; margin-bottom: 6px;
      background: ${dark ? '#1e1e2e' : '#f4f4f8'}; cursor: pointer;
      border: 1px solid transparent; transition: border-color .15s;
      display: flex; flex-direction: column; gap: 3px;
    }
    .result-item:hover { border-color: ${colors.accent}; }
    .result-row { display: flex; align-items: center; gap: 6px; justify-content: space-between; }
    .result-name { font-size: 13px; font-weight: 600; flex: 1; }
    .result-type { font-size: 10px; padding: 2px 6px; border-radius: 10px;
      background: ${colors.accent}22; color: ${colors.accent}; white-space: nowrap; }
    .result-addr { font-size: 11px; color: ${colors.text}88; }
    .result-coords { font-size: 10px; color: ${colors.text}55; }
    .pin-btn {
      background: none; border: none; cursor: pointer; font-size: 16px; padding: 2px 4px;
      line-height: 1; color: ${colors.accent};
    }
    #pins-area {
      border-top: 1px solid ${colors.grid}; display: flex; flex-direction: column;
      max-height: 55%; overflow: hidden;
    }
    #pins-header {
      padding: 8px 12px; font-size: 12px; font-weight: 700;
      color: ${colors.text}88; letter-spacing: .04em; text-transform: uppercase;
      border-bottom: 1px solid ${colors.grid};
      display: flex; align-items: center; justify-content: space-between;
    }
    #pins-list { overflow-y: auto; padding: 8px; flex: 1; }
    .pin-card {
      padding: 8px 10px; border-radius: 8px; margin-bottom: 6px;
      background: ${dark ? '#1e1e2e' : '#f4f4f8'};
      border: 2px solid transparent; cursor: pointer; transition: border-color .15s;
    }
    .pin-card.selected { border-color: ${colors.accent}; }
    .pin-card-row { display: flex; align-items: flex-start; gap: 6px; justify-content: space-between; }
    .pin-card-name { font-size: 13px; font-weight: 600; flex: 1; }
    .pin-card-addr { font-size: 11px; color: ${colors.text}88; margin: 2px 0; }
    .pin-dist { font-size: 11px; font-weight: 600; color: ${colors.accent}; margin-top: 2px; }
    .pin-note { font-size: 11px; color: ${colors.text}77; margin-top: 3px; font-style: italic; }
    .pin-actions { display: flex; gap: 4px; flex-shrink: 0; }
    .icon-btn {
      background: none; border: none; cursor: pointer; font-size: 14px;
      padding: 2px 3px; color: ${colors.text}99; line-height: 1;
    }
    .icon-btn:hover { color: ${colors.accent}; }
    textarea.note-edit {
      width: 100%; margin-top: 5px; padding: 5px 7px; border-radius: 6px;
      border: 1px solid ${colors.grid}; background: ${colors.background};
      color: ${colors.text}; font-size: 12px; resize: vertical; min-height: 52px;
      outline: none;
    }
    .note-btns { display: flex; gap: 6px; margin-top: 4px; }
    .note-save {
      padding: 3px 10px; border-radius: 5px; border: none;
      background: ${colors.accent}; color: #fff; font-size: 11px; cursor: pointer;
    }
    .note-cancel {
      padding: 3px 10px; border-radius: 5px; border: none;
      background: ${colors.grid}; color: ${colors.text}; font-size: 11px; cursor: pointer;
    }
    #map-container { flex: 1; position: relative; }
    #mapDiv { width: 100%; height: 100%; }
    #map-hint {
      position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%);
      background: ${colors.background}cc; border: 1px solid ${colors.grid};
      border-radius: 20px; padding: 5px 14px; font-size: 11px; color: ${colors.text}88;
      pointer-events: none; white-space: nowrap;
    }
    #reverse-popup {
      display: none; position: absolute; top: 12px; left: 50%; transform: translateX(-50%);
      background: ${colors.background}; border: 1px solid ${colors.grid};
      border-radius: 10px; padding: 10px 14px; z-index: 999; min-width: 260px;
      box-shadow: 0 4px 16px #0004;
    }
    #reverse-popup .rp-name { font-size: 13px; font-weight: 600; margin-bottom: 2px; }
    #reverse-popup .rp-addr { font-size: 11px; color: ${colors.text}88; margin-bottom: 8px; }
    #reverse-popup .rp-row { display: flex; gap: 8px; }
    .rp-pin-btn {
      flex: 1; padding: 5px; border-radius: 6px; border: none;
      background: ${colors.accent}; color: #fff; cursor: pointer; font-size: 12px;
    }
    .rp-dismiss {
      padding: 5px 10px; border-radius: 6px; border: 1px solid ${colors.grid};
      background: none; color: ${colors.text}; cursor: pointer; font-size: 12px;
    }
    #status-msg {
      position: absolute; top: 12px; right: 12px;
      background: ${colors.background}cc; border: 1px solid ${colors.grid};
      border-radius: 8px; padding: 5px 12px; font-size: 12px; color: ${colors.text}88;
      pointer-events: none; z-index: 998;
    }
  `;
  document.head.appendChild(style);

  // ── DOM ──────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = `
    <div id="root">
      <div id="sidebar">
        <div id="search-area">
          <input id="search-input" placeholder="Search any place or address…" />
          <button id="search-btn">🔍</button>
        </div>
        <div id="results-list"><p style="padding:10px;font-size:12px;color:${colors.text}66">Search results will appear here.</p></div>
        <div id="pins-area">
          <div id="pins-header">
            <span>📍 Pinned places</span>
            <span id="pin-count" style="font-weight:400"></span>
          </div>
          <div id="pins-list"><p style="padding:10px;font-size:12px;color:${colors.text}66">No pins yet.</p></div>
        </div>
      </div>
      <div id="map-container">
        <div id="mapDiv"></div>
        <div id="map-hint">Click anywhere on the map to identify a place</div>
        <div id="reverse-popup">
          <div class="rp-name" id="rp-name"></div>
          <div class="rp-addr" id="rp-addr"></div>
          <div class="rp-row">
            <button class="rp-pin-btn" id="rp-pin">📍 Pin this place</button>
            <button class="rp-dismiss" id="rp-dismiss">Dismiss</button>
          </div>
        </div>
        <div id="status-msg" style="display:none"></div>
      </div>
    </div>
  `;

  // ── Leaflet ──────────────────────────────────────────────────────────────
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

  const map = L.map(ctx.mount.querySelector('#mapDiv'), { maxZoom: ctx.map.maxZoom })
    .setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);

  ctx.onThemeChange(() => {});
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── State ────────────────────────────────────────────────────────────────
  let results = [];
  let pins = {};        // key -> { key, name, addr, lat, lng, note }
  let selectedPinKey = null; // for distance mode
  let editingKey = null;
  let pendingReverse = null; // { name, addr, lat, lng }

  // markers
  const resultMarkers = [];
  const pinMarkers = {};   // key -> L.marker
  const distanceLines = {}; // key -> L.polyline

  // ── Helpers ──────────────────────────────────────────────────────────────
  function haversineDist(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat/2)**2 +
      Math.cos(lat1*Math.PI/180) * Math.cos(lat2*Math.PI/180) * Math.sin(dLng/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  }

  function fmtDist(km) {
    return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
  }

  function showStatus(msg, ms = 2000) {
    const el = ctx.mount.querySelector('#status-msg');
    el.textContent = msg; el.style.display = 'block';
    setTimeout(() => { el.style.display = 'none'; }, ms);
  }

  function goldIcon() {
    return L.divIcon({
      html: `<div style="font-size:22px;line-height:1;filter:drop-shadow(0 1px 2px #0006)">📍</div>`,
      className: '', iconAnchor: [11, 22], popupAnchor: [0, -22]
    });
  }

  function selectedIcon() {
    return L.divIcon({
      html: `<div style="font-size:26px;line-height:1;filter:drop-shadow(0 2px 4px #0008)">📍</div>`,
      className: '', iconAnchor: [13, 26], popupAnchor: [0, -26]
    });
  }

  function pinPopupHtml(p, distKm) {
    const distLine = distKm != null ? `<div style="font-size:11px;color:${colors.accent};margin-top:2px">📏 ${fmtDist(distKm)}</div>` : '';
    return `<b style="font-size:13px">${p.name}</b><br>
      <span style="font-size:11px;color:#888">${p.addr}</span>${distLine}
      ${p.note ? `<br><i style="font-size:11px">${p.note}</i>` : ''}`;
  }

  // ── Load pins from store ─────────────────────────────────────────────────
  async function loadPins() {
    const items = await ctx.store.list();
    pins = {};
    for (const it of items) {
      if (it.key.startsWith('pin:')) pins[it.key] = it.value;
    }
    renderPinsList();
    renderPinMarkers();
    fitToPins();
  }

  function fitToPins() {
    const all = Object.values(pins);
    if (all.length === 0) return;
    const bounds = L.latLngBounds(all.map(p => [p.lat, p.lng]));
    map.fitBounds(bounds, { padding: [40, 40] });
  }

  // ── Clear distance lines ─────────────────────────────────────────────────
  function clearDistanceLines() {
    for (const line of Object.values(distanceLines)) map.removeLayer(line);
    for (const k of Object.keys(distanceLines)) delete distanceLines[k];
  }

  // ── Draw distance lines from selected pin ───────────────────────────────
  function drawDistanceLines(selKey) {
    clearDistanceLines();
    if (!selKey || !pins[selKey]) return;
    const sel = pins[selKey];
    for (const [k, p] of Object.entries(pins)) {
      if (k === selKey) continue;
      const line = L.polyline([[sel.lat, sel.lng], [p.lat, p.lng]], {
        color: colors.accent, weight: 2, opacity: 0.7, dashArray: '6 4'
      }).addTo(map);
      distanceLines[k] = line;
    }
  }

  // ── Render pin markers ───────────────────────────────────────────────────
  function renderPinMarkers() {
    // remove old
    for (const m of Object.values(pinMarkers)) map.removeLayer(m);
    for (const k of Object.keys(pinMarkers)) delete pinMarkers[k];

    for (const [k, p] of Object.entries(pins)) {
      const isSelected = k === selectedPinKey;
      const selPin = selectedPinKey && pins[selectedPinKey];
      const distKm = selPin && k !== selectedPinKey
        ? haversineDist(selPin.lat, selPin.lng, p.lat, p.lng) : null;
      const m = L.marker([p.lat, p.lng], {
        icon: isSelected ? selectedIcon() : goldIcon()
      })
        .addTo(map)
        .bindPopup(pinPopupHtml(p, distKm));
      m.on('click', () => selectPin(k));
      pinMarkers[k] = m;
    }
  }

  // ── Select / deselect a pin ──────────────────────────────────────────────
  function selectPin(key) {
    if (selectedPinKey === key) {
      // deselect
      selectedPinKey = null;
      clearDistanceLines();
      renderPinMarkers();
      renderPinsList();
      return;
    }
    selectedPinKey = key;
    drawDistanceLines(key);
    renderPinMarkers();
    renderPinsList();
    const p = pins[key];
    if (p) map.flyTo([p.lat, p.lng], Math.max(map.getZoom(), 8), { duration: 0.8 });
  }

  // ── Render pins list ─────────────────────────────────────────────────────
  function renderPinsList() {
    const el = ctx.mount.querySelector('#pins-list');
    const count = ctx.mount.querySelector('#pin-count');
    const all = Object.values(pins);
    count.textContent = all.length ? `${all.length}` : '';
    if (!all.length) {
      el.innerHTML = `<p style="padding:10px;font-size:12px;color:${colors.text}66">No pins yet.</p>`;
      return;
    }

    const selPin = selectedPinKey && pins[selectedPinKey];

    // build list with distances if a pin selected
    let list = all.map(p => {
      const distKm = selPin && p.key !== selectedPinKey
        ? haversineDist(selPin.lat, selPin.lng, p.lat, p.lng) : null;
      return { ...p, distKm };
    });

    // sort: selected first, then by distance if in distance mode
    if (selPin) {
      list = list.filter(p => p.key !== selectedPinKey);
      list.sort((a, b) => (a.distKm ?? 0) - (b.distKm ?? 0));
      const selEntry = all.find(p => p.key === selectedPinKey);
      if (selEntry) list.unshift({ ...selEntry, distKm: null });
    }

    el.innerHTML = list.map(p => {
      const isSelected = p.key === selectedPinKey;
      const isEditing = p.key === editingKey;
      const distHtml = p.distKm != null
        ? `<div class="pin-dist">📏 ${fmtDist(p.distKm)}</div>` : '';
      const noteHtml = p.note
        ? `<div class="pin-note">${p.note}</div>` : '';
      const editHtml = isEditing ? `
        <textarea class="note-edit" data-key="${p.key}">${p.note || ''}</textarea>
        <div class="note-btns">
          <button class="note-save" data-key="${p.key}">Save</button>
          <button class="note-cancel">Cancel</button>
        </div>` : '';
      return `
        <div class="pin-card ${isSelected ? 'selected' : ''}" data-key="${p.key}">
          <div class="pin-card-row">
            <div class="pin-card-name">${isSelected ? '🔵 ' : ''}${p.name}</div>
            <div class="pin-actions">
              <button class="icon-btn edit-btn" data-key="${p.key}" title="Edit note">✏️</button>
              <button class="icon-btn del-btn" data-key="${p.key}" title="Remove">✕</button>
            </div>
          </div>
          <div class="pin-card-addr">${p.addr}</div>
          ${distHtml}${noteHtml}${editHtml}
        </div>`;
    }).join('');

    // events
    el.querySelectorAll('.pin-card').forEach(card => {
      card.addEventListener('click', e => {
        if (e.target.closest('button') || e.target.closest('textarea')) return;
        const k = card.dataset.key;
        selectPin(k);
      });
    });
    el.querySelectorAll('.del-btn').forEach(btn => {
      btn.addEventListener('click', async e => {
        e.stopPropagation();
        const k = btn.dataset.key;
        await ctx.store.delete(k);
        if (selectedPinKey === k) { selectedPinKey = null; clearDistanceLines(); }
        delete pins[k];
        if (pinMarkers[k]) { map.removeLayer(pinMarkers[k]); delete pinMarkers[k]; }
        if (distanceLines[k]) { map.removeLayer(distanceLines[k]); delete distanceLines[k]; }
        renderPinsList();
      });
    });
    el.querySelectorAll('.edit-btn').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const k = btn.dataset.key;
        editingKey = editingKey === k ? null : k;
        renderPinsList();
      });
    });
    el.querySelectorAll('.note-save').forEach(btn => {
      btn.addEventListener('click', async e => {
        e.stopPropagation();
        const k = btn.dataset.key;
        const ta = el.querySelector(`textarea[data-key="${k}"]`);
        const note = ta ? ta.value.trim() : '';
        pins[k] = { ...pins[k], note };
        await ctx.store.put(k, pins[k]);
        editingKey = null;
        renderPinsList();
        renderPinMarkers();
      });
    });
    el.querySelectorAll('.note-cancel').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        editingKey = null;
        renderPinsList();
      });
    });
  }

  // ── Add pin ──────────────────────────────────────────────────────────────
  async function addPin(name, addr, lat, lng) {
    const key = 'pin:' + crypto.randomUUID();
    const p = { key, name, addr, lat: +lat, lng: +lng, note: '' };
    pins[key] = p;
    await ctx.store.put(key, p);
    renderPinsList();
    renderPinMarkers();
    showStatus('📍 Pinned!');
  }

  // ── Search ───────────────────────────────────────────────────────────────
  async function doSearch(q) {
    if (!q.trim()) return;
    ctx.setState({ lastSearch: q });
    const el = ctx.mount.querySelector('#results-list');
    el.innerHTML = `<p style="padding:10px;font-size:12px;color:${colors.text}66">Searching…</p>`;
    resultMarkers.forEach(m => map.removeLayer(m));
    resultMarkers.length = 0;

    const res = await ctx.data.http({
      url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&addressdetails=1&limit=8`,
      headers: { 'Accept-Language': 'en' },
      cacheSeconds: 60
    });

    if (res.status !== 200 || !Array.isArray(res.data) || !res.data.length) {
      el.innerHTML = `<p style="padding:10px;font-size:12px;color:${colors.text}66">No results found.</p>`;
      return;
    }

    results = res.data.map(r => ({
      name: r.display_name.split(',')[0],
      addr: r.display_name,
      lat: parseFloat(r.lat),
      lng: parseFloat(r.lon),
      type: r.type || r.category || '?',
      category: r.category || ''
    }));

    // place result markers (blue)
    results.forEach((r, i) => {
      const m = L.marker([r.lat, r.lng])
        .addTo(map)
        .bindPopup(`<b>${r.name}</b><br><span style="font-size:11px">${r.type}</span>`);
      resultMarkers.push(m);
    });

    if (results.length) {
      const bounds = L.latLngBounds(results.map(r => [r.lat, r.lng]));
      map.fitBounds(bounds, { padding: [40, 40] });
    }

    el.innerHTML = results.map((r, i) => `
      <div class="result-item" data-i="${i}">
        <div class="result-row">
          <span class="result-name">${r.name}</span>
          <span class="result-type">${r.type}</span>
          <button class="pin-btn" data-i="${i}" title="Pin">＋</button>
        </div>
        <div class="result-addr">${r.addr}</div>
        <div class="result-coords">${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}</div>
      </div>`).join('');

    el.querySelectorAll('.result-item').forEach(item => {
      item.addEventListener('click', e => {
        if (e.target.closest('.pin-btn')) return;
        const r = results[+item.dataset.i];
        map.flyTo([r.lat, r.lng], 14, { duration: 0.8 });
        resultMarkers[+item.dataset.i]?.openPopup();
      });
    });
    el.querySelectorAll('.pin-btn').forEach(btn => {
      btn.addEventListener('click', async e => {
        e.stopPropagation();
        const r = results[+btn.dataset.i];
        await addPin(r.name, r.addr, r.lat, r.lng);
        btn.textContent = '📍'; btn.disabled = true;
      });
    });
  }

  // ── Reverse geocode on map click ─────────────────────────────────────────
  map.on('click', async (e) => {
    const { lat, lng } = e.latlng;
    showStatus('Looking up…', 5000);
    const res = await ctx.data.http({
      url: `https://nominatim.openstreetmap.org/reverse?lat=${lat.toFixed(6)}&lon=${lng.toFixed(6)}&format=jsonv2`,
      headers: { 'Accept-Language': 'en' },
      cacheSeconds: 30
    });
    const statusEl = ctx.mount.querySelector('#status-msg');
    statusEl.style.display = 'none';

    if (res.status !== 200 || !res.data || res.data.error) {
      showStatus('No place found here.', 2000); return;
    }
    const d = res.data;
    pendingReverse = {
      name: d.display_name.split(',')[0],
      addr: d.display_name,
      lat: parseFloat(d.lat),
      lng: parseFloat(d.lon)
    };
    const pop = ctx.mount.querySelector('#reverse-popup');
    ctx.mount.querySelector('#rp-name').textContent = pendingReverse.name;
    ctx.mount.querySelector('#rp-addr').textContent = pendingReverse.addr;
    pop.style.display = 'block';
  });

  ctx.mount.querySelector('#rp-pin').addEventListener('click', async () => {
    if (!pendingReverse) return;
    await addPin(pendingReverse.name, pendingReverse.addr, pendingReverse.lat, pendingReverse.lng);
    ctx.mount.querySelector('#reverse-popup').style.display = 'none';
    pendingReverse = null;
  });
  ctx.mount.querySelector('#rp-dismiss').addEventListener('click', () => {
    ctx.mount.querySelector('#reverse-popup').style.display = 'none';
    pendingReverse = null;
  });

  // ── Search controls ──────────────────────────────────────────────────────
  const input = ctx.mount.querySelector('#search-input');
  ctx.mount.querySelector('#search-btn').addEventListener('click', () => doSearch(input.value));
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(input.value); });

  // ── Init ─────────────────────────────────────────────────────────────────
  await loadPins();
  if (ctx.state.lastSearch) {
    input.value = ctx.state.lastSearch;
  }

  ctx.onCleanup(() => { map.remove(); });
}
