export async function render(ctx) {
  const c = ctx.theme.colors;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;height:100%;overflow:hidden;font-family:system-ui,sans-serif;background:${c.background};color:${c.text};`;

  // Left panel
  const panel = document.createElement('div');
  panel.style.cssText = `width:320px;min-width:220px;max-width:380px;display:flex;flex-direction:column;border-right:1px solid ${c.grid};overflow:hidden;`;
  ctx.mount.appendChild(panel);

  // Map container
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1;min-width:0;position:relative;`;
  ctx.mount.appendChild(mapDiv);

  // ── Panel: search bar ─────────────────────────────────────────────────────
  const searchWrap = document.createElement('div');
  searchWrap.style.cssText = `padding:10px 10px 6px;display:flex;gap:6px;`;
  const input = document.createElement('input');
  input.placeholder = 'Search place or address…';
  input.value = ctx.state.lastQuery || '';
  input.style.cssText = `flex:1;padding:7px 10px;border-radius:8px;border:1px solid ${c.grid};background:${c.background};color:${c.text};font-size:13px;outline:none;`;
  const searchBtn = document.createElement('button');
  searchBtn.textContent = '⌕';
  searchBtn.title = 'Search';
  searchBtn.style.cssText = `padding:7px 11px;border-radius:8px;border:none;background:${c.accent};color:#fff;cursor:pointer;font-size:15px;`;
  searchWrap.append(input, searchBtn);
  panel.appendChild(searchWrap);

  // Results list
  const resultsList = document.createElement('div');
  resultsList.style.cssText = `padding:0 8px 4px;display:flex;flex-direction:column;gap:4px;`;
  panel.appendChild(resultsList);

  // Divider
  const divider = document.createElement('div');
  divider.style.cssText = `margin:4px 10px;border-top:1px solid ${c.grid};`;
  panel.appendChild(divider);

  // Pinned list header
  const pinnedHeader = document.createElement('div');
  pinnedHeader.style.cssText = `padding:6px 12px 2px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:${c.text}88;display:flex;justify-content:space-between;align-items:center;`;
  pinnedHeader.innerHTML = '<span>📍 Pinned places</span>';
  panel.appendChild(pinnedHeader);

  const pinnedList = document.createElement('div');
  pinnedList.style.cssText = `flex:1;overflow-y:auto;padding:4px 8px 10px;display:flex;flex-direction:column;gap:6px;`;
  panel.appendChild(pinnedList);

  // ── Leaflet ───────────────────────────────────────────────────────────────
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

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  const tiles = L.tileLayer(ctx.map.tileUrl('streets-v2'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl('streets-v2')));

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => { ro.disconnect(); map.remove(); });

  // ── Pin icon (gold) ───────────────────────────────────────────────────────
  const pinIcon = L.divIcon({
    className: '',
    html: `<div style="width:26px;height:36px;position:relative;">
      <svg viewBox="0 0 26 36" xmlns="http://www.w3.org/2000/svg" style="width:26px;height:36px;filter:drop-shadow(0 1px 2px #0006)">
        <path d="M13 0C5.82 0 0 5.82 0 13c0 9.75 13 23 13 23S26 22.75 26 13C26 5.82 20.18 0 13 0z" fill="${c.accent}"/>
        <circle cx="13" cy="13" r="5" fill="#fff" opacity=".9"/>
      </svg></div>`,
    iconSize: [26, 36],
    iconAnchor: [13, 36],
    popupAnchor: [0, -36],
  });

  // ── Search result icon (blue) ─────────────────────────────────────────────
  const resultIcon = L.divIcon({
    className: '',
    html: `<div style="width:22px;height:30px;">
      <svg viewBox="0 0 26 36" xmlns="http://www.w3.org/2000/svg" style="width:22px;height:30px;filter:drop-shadow(0 1px 2px #0006)">
        <path d="M13 0C5.82 0 0 5.82 0 13c0 9.75 13 23 13 23S26 22.75 26 13C26 5.82 20.18 0 13 0z" fill="#3b82f6"/>
        <circle cx="13" cy="13" r="5" fill="#fff" opacity=".9"/>
      </svg></div>`,
    iconSize: [22, 30],
    iconAnchor: [11, 30],
    popupAnchor: [0, -30],
  });

  // ── State ─────────────────────────────────────────────────────────────────
  let searchResults = [];
  let searchMarkers = [];
  let pinnedMarkers = {}; // key -> L.marker
  let pins = {};          // key -> { place, note }
  let editingKey = null;

  // ── Load saved pins ───────────────────────────────────────────────────────
  async function loadPins() {
    const items = await ctx.store.list();
    pins = {};
    for (const { key, value } of items) {
      if (key.startsWith('pin:')) pins[key] = value;
    }
  }

  // ── Render a popup for a pinned place ─────────────────────────────────────
  function pinPopup(key) {
    const { place, note } = pins[key];
    return `<div style="min-width:180px;max-width:240px;">
      <b style="font-size:13px;">${place.name || place.display_name.split(',')[0]}</b>
      <div style="font-size:11px;color:#666;margin:2px 0 6px;">${place.display_name}</div>
      ${note ? `<div style="font-size:12px;border-top:1px solid #ddd;padding-top:5px;white-space:pre-wrap;">${note.replace(/</g,'&lt;')}</div>` : ''}
    </div>`;
  }

  // ── Draw all pin markers on map ───────────────────────────────────────────
  function redrawPinMarkers() {
    Object.values(pinnedMarkers).forEach(m => map.removeLayer(m));
    pinnedMarkers = {};
    for (const [key, { place }] of Object.entries(pins)) {
      const lat = Number(place.lat), lng = Number(place.lon);
      const m = L.marker([lat, lng], { icon: pinIcon })
        .addTo(map)
        .bindPopup(pinPopup(key));
      pinnedMarkers[key] = m;
    }
  }

  // ── Fit map to all pins ───────────────────────────────────────────────────
  function fitToPins() {
    const entries = Object.values(pins);
    if (!entries.length) return;
    if (entries.length === 1) {
      const { place } = entries[0];
      map.setView([Number(place.lat), Number(place.lon)], 13);
    } else {
      const latlngs = entries.map(({ place }) => [Number(place.lat), Number(place.lon)]);
      map.fitBounds(L.latLngBounds(latlngs), { padding: [40, 40] });
    }
  }

  // ── Render pinned list ────────────────────────────────────────────────────
  function renderPinnedList() {
    pinnedList.innerHTML = '';
    const keys = Object.keys(pins);
    if (!keys.length) {
      const empty = document.createElement('div');
      empty.style.cssText = `color:${c.text}55;font-size:12px;padding:8px 4px;`;
      empty.textContent = 'No pins yet — search and click ＋ to pin a place.';
      pinnedList.appendChild(empty);
      return;
    }
    for (const key of keys) {
      const { place, note } = pins[key];
      const name = place.name || place.display_name.split(',')[0];
      const card = document.createElement('div');
      card.style.cssText = `background:${c.grid}22;border:1px solid ${c.grid};border-radius:9px;padding:8px 10px;cursor:pointer;`;

      const isEditing = editingKey === key;

      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:4px;">
          <div style="font-size:13px;font-weight:600;line-height:1.3;flex:1;">${name}</div>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button data-edit="${key}" title="Edit note" style="background:none;border:none;cursor:pointer;font-size:14px;padding:0 2px;opacity:.7;">✏️</button>
            <button data-del="${key}" title="Remove pin" style="background:none;border:none;cursor:pointer;font-size:14px;padding:0 2px;opacity:.7;">✕</button>
          </div>
        </div>
        <div style="font-size:11px;color:${c.text}77;margin-top:2px;">${place.type} · ${place.address ? (place.address.city||place.address.town||place.address.village||place.address.county||'') : ''}</div>
        ${isEditing ? `
          <textarea data-note="${key}" style="width:100%;margin-top:6px;padding:5px;border-radius:6px;border:1px solid ${c.accent};background:${c.background};color:${c.text};font-size:12px;resize:vertical;min-height:50px;box-sizing:border-box;">${note||''}</textarea>
          <div style="display:flex;gap:5px;margin-top:4px;">
            <button data-save="${key}" style="flex:1;padding:4px;border-radius:6px;border:none;background:${c.accent};color:#fff;cursor:pointer;font-size:12px;">Save</button>
            <button data-cancel="${key}" style="flex:1;padding:4px;border-radius:6px;border:none;background:${c.grid};color:${c.text};cursor:pointer;font-size:12px;">Cancel</button>
          </div>
        ` : (note ? `<div style="margin-top:5px;font-size:12px;border-top:1px solid ${c.grid};padding-top:4px;white-space:pre-wrap;color:${c.text}cc;">${note.replace(/</g,'&lt;')}</div>` : '')}
      `;

      // Fly to on card click (not on button clicks)
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-edit],[data-del],[data-save],[data-cancel],[data-note]')) return;
        const lat = Number(place.lat), lng = Number(place.lon);
        map.setView([lat, lng], 14);
        pinnedMarkers[key]?.openPopup();
      });

      card.querySelector('[data-edit]')?.addEventListener('click', () => {
        editingKey = key;
        renderPinnedList();
      });

      card.querySelector('[data-del]')?.addEventListener('click', async () => {
        await ctx.store.delete(key);
        delete pins[key];
        if (editingKey === key) editingKey = null;
        map.removeLayer(pinnedMarkers[key]);
        delete pinnedMarkers[key];
        renderPinnedList();
      });

      card.querySelector('[data-save]')?.addEventListener('click', async () => {
        const ta = card.querySelector(`[data-note="${key}"]`);
        pins[key].note = ta.value;
        await ctx.store.put(key, pins[key]);
        editingKey = null;
        // update popup
        pinnedMarkers[key]?.setPopupContent(pinPopup(key));
        renderPinnedList();
      });

      card.querySelector('[data-cancel]')?.addEventListener('click', () => {
        editingKey = null;
        renderPinnedList();
      });

      pinnedList.appendChild(card);
    }
  }

  // ── Pin a place ───────────────────────────────────────────────────────────
  async function pinPlace(place) {
    const key = 'pin:' + place.place_id;
    if (pins[key]) {
      // already pinned — fly to it
      map.setView([Number(place.lat), Number(place.lon)], 14);
      pinnedMarkers[key]?.openPopup();
      return;
    }
    pins[key] = { place, note: '' };
    await ctx.store.put(key, pins[key]);
    // add marker
    const lat = Number(place.lat), lng = Number(place.lon);
    const m = L.marker([lat, lng], { icon: pinIcon })
      .addTo(map)
      .bindPopup(pinPopup(key));
    pinnedMarkers[key] = m;
    editingKey = key; // open note editor immediately
    renderPinnedList();
  }

  // ── Render search results ─────────────────────────────────────────────────
  function renderResults(results) {
    resultsList.innerHTML = '';
    searchMarkers.forEach(m => map.removeLayer(m));
    searchMarkers = [];

    if (!results.length) {
      const el = document.createElement('div');
      el.style.cssText = `font-size:12px;color:${c.text}77;padding:4px 4px;`;
      el.textContent = 'No results found.';
      resultsList.appendChild(el);
      return;
    }

    const bounds = [];
    results.forEach((hit, i) => {
      const lat = Number(hit.lat), lng = Number(hit.lon);
      bounds.push([lat, lng]);

      // Map marker
      const m = L.marker([lat, lng], { icon: resultIcon })
        .addTo(map)
        .bindPopup(`<b>${hit.name || hit.display_name.split(',')[0]}</b><br><span style="font-size:11px;">${hit.display_name}</span>`);
      searchMarkers.push(m);

      // Result card
      const card = document.createElement('div');
      card.style.cssText = `background:${c.grid}22;border:1px solid ${c.grid};border-radius:8px;padding:7px 9px;display:flex;gap:7px;align-items:flex-start;cursor:pointer;`;

      const isPinned = !!pins['pin:' + hit.place_id];
      card.innerHTML = `
        <div style="flex:0 0 22px;height:22px;border-radius:50%;background:${c.accent};color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;">${i+1}</div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${hit.name || hit.display_name.split(',')[0]}</div>
          <div style="font-size:10px;color:${c.text}77;margin:1px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${hit.display_name}</div>
          <span style="font-size:10px;background:${c.accent}22;color:${c.accent};border-radius:4px;padding:1px 5px;">${hit.type}</span>
        </div>
        <button data-pin title="${isPinned?'Already pinned':'Pin this place'}" style="background:none;border:none;cursor:pointer;font-size:16px;padding:0;flex-shrink:0;opacity:${isPinned?'1':'.45'};">${isPinned?'📍':'＋'}</button>
      `;

      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-pin]')) {
          pinPlace(hit);
          // refresh all result cards to update pin badges
          renderResults(searchResults);
          return;
        }
        map.setView([lat, lng], 14);
        m.openPopup();
      });

      resultsList.appendChild(card);
    });

    if (bounds.length > 1) {
      map.fitBounds(L.latLngBounds(bounds), { padding: [30, 30] });
    } else if (bounds.length === 1) {
      map.setView(bounds[0], 13);
    }
  }

  // ── Search ────────────────────────────────────────────────────────────────
  let searching = false;
  async function doSearch() {
    const q = input.value.trim();
    if (!q || searching) return;
    searching = true;
    searchBtn.disabled = true;
    resultsList.innerHTML = `<div style="font-size:12px;color:${c.text}77;padding:4px;">Searching…</div>`;
    ctx.setState({ lastQuery: q });
    try {
      const res = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=8&addressdetails=1`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300,
      });
      if (res.status !== 200) {
        resultsList.innerHTML = `<div style="font-size:12px;color:${c.down};padding:4px;">Error ${res.status}: ${res.text}</div>`;
        return;
      }
      searchResults = res.data || [];
      renderResults(searchResults);
    } catch (e) {
      resultsList.innerHTML = `<div style="font-size:12px;color:${c.down};padding:4px;">Error: ${e.message}</div>`;
    } finally {
      searching = false;
      searchBtn.disabled = false;
    }
  }

  searchBtn.addEventListener('click', doSearch);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

  // ── Init ──────────────────────────────────────────────────────────────────
  await loadPins();
  redrawPinMarkers();
  renderPinnedList();

  if (Object.keys(pins).length) fitToPins();
}
