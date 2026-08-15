
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body, html { height: 100%; }
    #root {
      display: flex; height: 100%; width: 100%;
      font-family: system-ui, sans-serif;
      background: ${colors.background};
      color: ${colors.text};
      overflow: hidden;
    }
    #sidebar {
      width: 320px; min-width: 220px; max-width: 380px;
      display: flex; flex-direction: column;
      border-right: 1px solid ${colors.grid};
      overflow: hidden;
    }
    #search-area {
      padding: 10px 10px 8px;
      border-bottom: 1px solid ${colors.grid};
      flex-shrink: 0;
    }
    #search-row { display: flex; gap: 6px; }
    #search-input {
      flex: 1; padding: 7px 10px; border-radius: 8px;
      border: 1px solid ${colors.grid};
      background: ${dark ? '#1e1e2e' : '#f5f5f7'};
      color: ${colors.text}; font-size: 13px; outline: none;
    }
    #search-input:focus { border-color: ${colors.accent}; }
    #search-btn {
      padding: 7px 13px; border-radius: 8px; border: none;
      background: ${colors.accent}; color: #fff;
      font-size: 13px; cursor: pointer; white-space: nowrap;
    }
    #search-btn:hover { opacity: 0.85; }
    #results-list { overflow-y: auto; flex-shrink: 0; max-height: 38%; }
    #results-list.hidden { display: none; }
    .result-item {
      display: flex; align-items: flex-start; gap: 8px;
      padding: 8px 10px; cursor: pointer;
      border-bottom: 1px solid ${colors.grid};
      transition: background 0.15s;
    }
    .result-item:hover { background: ${dark ? '#ffffff12' : '#00000008'}; }
    .result-num {
      min-width: 22px; height: 22px; border-radius: 50%;
      background: ${colors.accent}; color: #fff;
      display: flex; align-items: center; justify-content: center;
      font-size: 11px; font-weight: 700; flex-shrink: 0; margin-top: 1px;
    }
    .result-body { flex: 1; min-width: 0; }
    .result-name { font-size: 13px; font-weight: 600; line-height: 1.3; }
    .result-addr { font-size: 11px; opacity: 0.65; line-height: 1.4; margin-top: 2px; word-break: break-word; }
    .result-type {
      font-size: 10px; padding: 1px 6px; border-radius: 10px;
      background: ${dark ? '#ffffff20' : '#00000012'};
      display: inline-block; margin-top: 3px;
    }
    .pin-btn {
      background: none; border: none; font-size: 18px; cursor: pointer;
      padding: 0 2px; flex-shrink: 0; line-height: 1;
      opacity: 0.7; transition: opacity 0.15s;
    }
    .pin-btn:hover { opacity: 1; }
    #pinned-section {
      flex: 1; overflow-y: auto;
      border-top: 1px solid ${colors.grid};
    }
    #pinned-header {
      padding: 8px 10px 5px;
      font-size: 11px; font-weight: 700; letter-spacing: 0.05em;
      opacity: 0.5; text-transform: uppercase; flex-shrink: 0;
      position: sticky; top: 0;
      background: ${colors.background}; z-index: 1;
    }
    .pin-card {
      padding: 8px 10px; border-bottom: 1px solid ${colors.grid};
      cursor: pointer; transition: background 0.15s;
    }
    .pin-card:hover { background: ${dark ? '#ffffff0e' : '#00000006'}; }
    .pin-card-top { display: flex; align-items: flex-start; gap: 6px; }
    .pin-icon { font-size: 16px; flex-shrink: 0; margin-top: 1px; }
    .pin-name { font-size: 13px; font-weight: 600; flex: 1; min-width: 0; line-height: 1.3; }
    .pin-addr { font-size: 11px; opacity: 0.6; line-height: 1.4; margin-top: 2px; word-break: break-word; }
    .pin-note-text { font-size: 12px; margin-top: 5px; padding: 5px 7px; border-radius: 6px;
      background: ${dark ? '#ffffff10' : '#00000008'}; line-height: 1.45; white-space: pre-wrap; }
    .pin-actions { display: flex; gap: 5px; margin-top: 6px; }
    .pin-action-btn {
      font-size: 11px; padding: 3px 9px; border-radius: 6px; border: none;
      cursor: pointer; background: ${dark ? '#ffffff18' : '#00000010'};
      color: ${colors.text};
    }
    .pin-action-btn:hover { opacity: 0.8; }
    .note-editor { margin-top: 6px; }
    .note-textarea {
      width: 100%; font-size: 12px; padding: 5px 7px; border-radius: 6px;
      border: 1px solid ${colors.grid}; resize: vertical; min-height: 56px;
      background: ${dark ? '#1e1e2e' : '#f5f5f7'}; color: ${colors.text}; outline: none;
    }
    .note-textarea:focus { border-color: ${colors.accent}; }
    .note-save-row { display: flex; gap: 5px; margin-top: 4px; }
    .note-save-btn {
      font-size: 11px; padding: 3px 9px; border-radius: 6px; border: none;
      cursor: pointer; background: ${colors.accent}; color: #fff;
    }
    .note-cancel-btn {
      font-size: 11px; padding: 3px 9px; border-radius: 6px; border: none;
      cursor: pointer; background: ${dark ? '#ffffff18' : '#00000010'};
      color: ${colors.text};
    }
    #map { flex: 1; min-width: 0; }
    #status-msg {
      padding: 8px 10px; font-size: 12px; opacity: 0.65;
      text-align: center; flex-shrink: 0;
    }
    /* click-to-pin popup styles */
    .map-pin-popup { font-size: 13px; min-width: 200px; }
    .map-pin-popup .popup-name { font-weight: 600; margin-bottom: 4px; line-height: 1.4; }
    .map-pin-popup .popup-addr { font-size: 11px; opacity: 0.7; margin-bottom: 8px; line-height: 1.4; }
    .map-pin-popup .popup-pin-btn {
      width: 100%; padding: 5px; border-radius: 6px; border: none;
      background: ${colors.accent}; color: #fff; font-size: 12px; cursor: pointer;
    }
    .map-pin-popup .popup-pin-btn:hover { opacity: 0.85; }
    .map-pin-popup .popup-already { font-size: 11px; opacity: 0.5; text-align: center; }
  `;
  document.head.appendChild(style);

  // ── DOM ───────────────────────────────────────────────────────────────────
  const root = document.createElement('div');
  root.id = 'root';
  ctx.mount.appendChild(root);

  const sidebar = document.createElement('div');
  sidebar.id = 'sidebar';
  root.appendChild(sidebar);

  // Search area
  const searchArea = document.createElement('div');
  searchArea.id = 'search-area';
  searchArea.innerHTML = `
    <div id="search-row">
      <input id="search-input" placeholder="Search any place or address…" autocomplete="off"/>
      <button id="search-btn">Search</button>
    </div>
  `;
  sidebar.appendChild(searchArea);

  const statusMsg = document.createElement('div');
  statusMsg.id = 'status-msg';
  statusMsg.textContent = 'Type a place to search, or click the map to pin any point.';
  sidebar.appendChild(statusMsg);

  const resultsList = document.createElement('div');
  resultsList.id = 'results-list';
  resultsList.classList.add('hidden');
  sidebar.appendChild(resultsList);

  const pinnedSection = document.createElement('div');
  pinnedSection.id = 'pinned-section';
  sidebar.appendChild(pinnedSection);

  // Map
  const mapDiv = document.createElement('div');
  mapDiv.id = 'map';
  root.appendChild(mapDiv);

  // ── Leaflet ───────────────────────────────────────────────────────────────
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

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl('streets-v2'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());
  ctx.onCleanup(() => map.remove());

  // ── Icons ─────────────────────────────────────────────────────────────────
  const goldIcon = L.divIcon({
    html: '<div style="font-size:22px;line-height:1;filter:drop-shadow(0 1px 2px #0008)">📍</div>',
    className: '', iconAnchor: [11, 22], popupAnchor: [0, -22],
  });
  const blueIcon = L.divIcon({
    html: '<div style="font-size:20px;line-height:1;filter:drop-shadow(0 1px 2px #0008)">📌</div>',
    className: '', iconAnchor: [10, 20], popupAnchor: [0, -20],
  });
  const clickIcon = L.divIcon({
    html: '<div style="font-size:20px;line-height:1;filter:drop-shadow(0 1px 2px #0008)">❓</div>',
    className: '', iconAnchor: [10, 20], popupAnchor: [0, -20],
  });

  // ── State ─────────────────────────────────────────────────────────────────
  let searchResults = [];
  let resultMarkers = [];
  let pinnedMarkers = {};  // key -> L.marker
  let editingKey = null;
  let clickMarker = null;  // ephemeral marker for map-click reverse geocode

  // ── Store helpers ─────────────────────────────────────────────────────────
  async function loadPins() {
    const items = await ctx.store.list();
    return items
      .filter(i => i.key.startsWith('pin:'))
      .sort((a, b) => (a.value.pinnedAt || 0) - (b.value.pinnedAt || 0));
  }

  function isPinned(lat, lon) {
    // check by rounded coords to avoid float fuzz
    return Object.values(pinnedMarkers).some(() => false); // use store check below
  }

  async function isPinnedByCoord(lat, lon) {
    const items = await loadPins();
    return items.some(i =>
      Math.abs(i.value.lat - parseFloat(lat)) < 0.00001 &&
      Math.abs(i.value.lon - parseFloat(lon)) < 0.00001
    );
  }

  // ── Render pinned list + markers ──────────────────────────────────────────
  async function renderPins() {
    const pins = await loadPins();

    // clear old pin markers
    Object.values(pinnedMarkers).forEach(m => map.removeLayer(m));
    pinnedMarkers = {};

    // rebuild panel
    pinnedSection.innerHTML = '';
    const header = document.createElement('div');
    header.id = 'pinned-header';
    header.textContent = pins.length ? `📍 Pinned (${pins.length})` : '📍 Pinned places';
    pinnedSection.appendChild(header);

    if (!pins.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:14px 12px;font-size:12px;opacity:0.45;text-align:center;';
      empty.textContent = 'No pins yet. Search for a place or click the map.';
      pinnedSection.appendChild(empty);
    }

    const bounds = [];

    pins.forEach(({ key, value: pin }) => {
      const lat = parseFloat(pin.lat);
      const lon = parseFloat(pin.lon);
      bounds.push([lat, lon]);

      // marker
      const marker = L.marker([lat, lon], { icon: goldIcon }).addTo(map);
      const popupContent = () => {
        const d = document.createElement('div');
        d.style.cssText = 'min-width:180px;font-size:13px;';
        d.innerHTML = `<div style="font-weight:700;margin-bottom:2px;">${escHtml(pin.name)}</div>
          <div style="font-size:11px;opacity:0.65;margin-bottom:${pin.note ? '6px' : '0'}">${escHtml(pin.address)}</div>
          ${pin.note ? `<div style="font-size:12px;padding:4px 6px;border-radius:5px;background:${dark ? '#ffffff15' : '#0000000a'};white-space:pre-wrap;">${escHtml(pin.note)}</div>` : ''}`;
        return d;
      };
      marker.bindPopup(popupContent);
      pinnedMarkers[key] = marker;

      // card
      const card = document.createElement('div');
      card.className = 'pin-card';
      card.dataset.key = key;

      const isEditing = editingKey === key;

      card.innerHTML = `
        <div class="pin-card-top">
          <div class="pin-icon">📍</div>
          <div class="pin-body" style="flex:1;min-width:0;">
            <div class="pin-name">${escHtml(pin.name)}</div>
            <div class="pin-addr">${escHtml(pin.address)}</div>
            ${pin.note && !isEditing ? `<div class="pin-note-text">${escHtml(pin.note)}</div>` : ''}
          </div>
          <button class="pin-action-btn remove-btn" title="Remove pin" style="font-size:14px;padding:2px 6px;">✕</button>
        </div>
        <div class="pin-actions">
          <button class="pin-action-btn edit-btn">✏️ ${pin.note ? 'Edit note' : 'Add note'}</button>
          <button class="pin-action-btn fly-btn">🗺 Show</button>
        </div>
        ${isEditing ? `
          <div class="note-editor">
            <textarea class="note-textarea" placeholder="Add a note…">${escHtml(pin.note || '')}</textarea>
            <div class="note-save-row">
              <button class="note-save-btn">Save</button>
              <button class="note-cancel-btn">Cancel</button>
            </div>
          </div>` : ''}
      `;

      card.querySelector('.fly-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        map.setView([lat, lon], 15);
        marker.openPopup();
      });
      card.querySelector('.remove-btn').addEventListener('click', async (e) => {
        e.stopPropagation();
        await ctx.store.delete(key);
        if (editingKey === key) editingKey = null;
        renderPins();
      });
      card.querySelector('.edit-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        editingKey = isEditing ? null : key;
        renderPins();
      });
      if (isEditing) {
        card.querySelector('.note-save-btn').addEventListener('click', async (e) => {
          e.stopPropagation();
          const val = card.querySelector('.note-textarea').value.trim();
          await ctx.store.put(key, { ...pin, note: val });
          editingKey = null;
          renderPins();
        });
        card.querySelector('.note-cancel-btn').addEventListener('click', (e) => {
          e.stopPropagation();
          editingKey = null;
          renderPins();
        });
      }

      card.addEventListener('click', () => {
        map.setView([lat, lon], 15);
        marker.openPopup();
      });

      pinnedSection.appendChild(card);
    });

    // fit map if pins exist and no search results are shown
    if (bounds.length && !searchResults.length) {
      if (bounds.length === 1) {
        map.setView(bounds[0], 13);
      } else {
        map.fitBounds(bounds, { padding: [30, 30] });
      }
    }
  }

  // ── Pin a place ───────────────────────────────────────────────────────────
  async function pinPlace(place) {
    const key = 'pin:' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    await ctx.store.put(key, {
      name: place.name,
      address: place.address,
      lat: place.lat,
      lon: place.lon,
      note: '',
      pinnedAt: Date.now(),
    });
    editingKey = null;
    await renderPins();
  }

  // ── Search ────────────────────────────────────────────────────────────────
  const input = searchArea.querySelector('#search-input');
  const searchBtn = searchArea.querySelector('#search-btn');

  // restore last query
  if (ctx.state.lastQuery) input.value = ctx.state.lastQuery;

  async function doSearch() {
    const q = input.value.trim();
    if (!q) return;
    ctx.setState({ lastQuery: q });
    statusMsg.textContent = 'Searching…';
    resultsList.classList.add('hidden');
    resultsList.innerHTML = '';

    // clear old result markers
    resultMarkers.forEach(m => map.removeLayer(m));
    resultMarkers = [];
    searchResults = [];

    const res = await ctx.data.http({
      url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&addressdetails=1&limit=8`,
      headers: { 'Accept-Language': 'en' },
      cacheSeconds: 60,
    });

    if (res.status !== 200 || !res.data?.length) {
      statusMsg.textContent = res.status !== 200
        ? `Error ${res.status} from Nominatim.`
        : 'No results found.';
      return;
    }

    searchResults = res.data;
    statusMsg.textContent = `${searchResults.length} result${searchResults.length !== 1 ? 's' : ''} — click to fly, 📌 to pin.`;
    resultsList.classList.remove('hidden');

    const bounds = [];

    searchResults.forEach((place, i) => {
      const lat = parseFloat(place.lat);
      const lon = parseFloat(place.lon);
      const name = place.name || place.display_name.split(',')[0];
      const addr = place.display_name;
      const type = [place.category, place.type].filter(Boolean).join(' / ');
      bounds.push([lat, lon]);

      const marker = L.marker([lat, lon], { icon: blueIcon }).addTo(map);
      marker.bindPopup(`<b>${escHtml(name)}</b><br><small>${escHtml(addr)}</small>`);
      resultMarkers.push(marker);

      const item = document.createElement('div');
      item.className = 'result-item';
      item.innerHTML = `
        <div class="result-num">${i + 1}</div>
        <div class="result-body">
          <div class="result-name">${escHtml(name)}</div>
          <div class="result-addr">${escHtml(addr)}</div>
          <span class="result-type">${escHtml(type)}</span>
        </div>
        <button class="pin-btn" title="Pin this place">📌</button>
      `;
      item.querySelector('.pin-btn').addEventListener('click', async (e) => {
        e.stopPropagation();
        const alreadyPinned = await isPinnedByCoord(lat, lon);
        if (!alreadyPinned) {
          await pinPlace({ name, address: addr, lat, lon });
          e.target.textContent = '📍';
          e.target.title = 'Already pinned';
        }
      });
      item.addEventListener('click', () => {
        map.setView([lat, lon], 15);
        marker.openPopup();
      });
      resultsList.appendChild(item);
    });

    if (bounds.length === 1) map.setView(bounds[0], 14);
    else map.fitBounds(bounds, { padding: [30, 30] });
  }

  searchBtn.addEventListener('click', doSearch);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

  // ── Map click → reverse geocode ───────────────────────────────────────────
  map.on('click', async (e) => {
    const { lat, lng } = e.latlng;

    // remove previous click marker
    if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; }

    // place a temporary "searching" marker
    clickMarker = L.marker([lat, lng], { icon: clickIcon }).addTo(map);
    clickMarker.bindPopup('<i style="font-size:12px;opacity:0.6">Reverse geocoding…</i>').openPopup();

    const res = await ctx.data.http({
      url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=jsonv2&addressdetails=1`,
      headers: { 'Accept-Language': 'en' },
      cacheSeconds: 30,
    });

    if (!clickMarker) return; // dismissed while loading

    if (res.status !== 200 || !res.data || res.data.error) {
      clickMarker.setPopupContent('<span style="font-size:12px;color:#e44">Could not reverse geocode this point.</span>');
      return;
    }

    const place = res.data;
    const name = place.name || place.display_name.split(',')[0];
    const address = place.display_name;
    const placeObj = { name, address, lat, lon: lng };

    // check if already pinned
    const alreadyPinned = await isPinnedByCoord(lat, lng);

    const popupEl = document.createElement('div');
    popupEl.className = 'map-pin-popup';
    popupEl.innerHTML = `
      <div class="popup-name">${escHtml(name)}</div>
      <div class="popup-addr">${escHtml(address)}</div>
      ${alreadyPinned
        ? '<div class="popup-already">Already in your pins 📍</div>'
        : '<button class="popup-pin-btn">📍 Add to pins</button>'}
    `;
    if (!alreadyPinned) {
      popupEl.querySelector('.popup-pin-btn').addEventListener('click', async () => {
        await pinPlace(placeObj);
        // update popup to show pinned
        if (clickMarker) {
          clickMarker.setPopupContent('<span style="font-size:12px;">📍 Pinned!</span>');
          setTimeout(() => { if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; } }, 1200);
        }
      });
    }

    clickMarker.setIcon(clickIcon);
    clickMarker.setPopupContent(popupEl).openPopup();
  });

  // dismiss click marker when popup closes
  map.on('popupclose', (e) => {
    if (clickMarker && e.popup === clickMarker.getPopup()) {
      setTimeout(() => { if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; } }, 100);
    }
  });

  // ── Init ──────────────────────────────────────────────────────────────────
  await renderPins();

  // ── Helpers ───────────────────────────────────────────────────────────────
  function escHtml(str) {
    return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
}
