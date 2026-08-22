export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text};
    font-family:system-ui,sans-serif; font-size:14px;
  `;

  // search bar
  const searchRow = document.createElement('div');
  searchRow.style.cssText = `
    display:flex; gap:8px; padding:12px 12px 8px;
    border-bottom:1px solid ${colors.grid};
  `;

  const input = document.createElement('input');
  input.placeholder = 'Search any place or address…';
  input.value = ctx.state.lastQuery || '';
  input.style.cssText = `
    flex:1; padding:8px 12px; border-radius:8px;
    border:1px solid ${colors.grid}; outline:none;
    background:${dark ? '#1e1e2e' : '#f5f5f7'}; color:${colors.text};
    font-size:14px;
  `;

  const btn = document.createElement('button');
  btn.textContent = 'Search';
  btn.style.cssText = `
    padding:8px 16px; border-radius:8px; border:none; cursor:pointer;
    background:${colors.accent}; color:#fff; font-size:14px; font-weight:600;
    white-space:nowrap;
  `;

  searchRow.append(input, btn);

  // body = results list + map, split horizontally
  const body = document.createElement('div');
  body.style.cssText = `
    display:flex; flex:1; overflow:hidden;
  `;

  // left pane – results
  const leftPane = document.createElement('div');
  leftPane.style.cssText = `
    width:320px; min-width:220px; display:flex; flex-direction:column;
    border-right:1px solid ${colors.grid}; overflow:hidden;
  `;

  const resultsScroll = document.createElement('div');
  resultsScroll.style.cssText = `
    flex:1; overflow-y:auto; padding:8px;
  `;

  const statusMsg = document.createElement('div');
  statusMsg.style.cssText = `
    padding:16px 12px; color:${colors.text}; opacity:.55; font-size:13px;
  `;
  statusMsg.textContent = 'Enter a place name or address above and press Search.';
  resultsScroll.appendChild(statusMsg);

  leftPane.appendChild(resultsScroll);

  // right pane – map
  const mapPane = document.createElement('div');
  mapPane.style.cssText = `flex:1; position:relative;`;

  body.append(leftPane, mapPane);
  ctx.mount.append(searchRow, body);

  // ── Leaflet setup ─────────────────────────────────────────────────────────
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

  const map = L.map(mapPane, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);

  L.tileLayer(ctx.map.tileUrl('streets-v2'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => {
    // tiles auto-theme, just invalidate so they reload
    map.eachLayer(l => { if (l.setUrl) l.setUrl(ctx.map.tileUrl('streets-v2')); });
  });

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(mapPane);
  ctx.onCleanup(() => ro.disconnect());
  ctx.onCleanup(() => map.remove());

  // active markers group
  let markersLayer = L.layerGroup().addTo(map);
  let selectedMarker = null;

  // ── saved notebook ────────────────────────────────────────────────────────
  // bottom of left pane: saved places
  const divider = document.createElement('div');
  divider.style.cssText = `
    padding:6px 12px 4px; font-size:11px; font-weight:700; text-transform:uppercase;
    letter-spacing:.06em; opacity:.45; border-top:1px solid ${colors.grid};
  `;
  divider.textContent = 'Saved Places';
  leftPane.appendChild(divider);

  const savedScroll = document.createElement('div');
  savedScroll.style.cssText = `
    max-height:140px; overflow-y:auto; padding:4px 8px 8px;
  `;
  leftPane.appendChild(savedScroll);

  async function renderSaved() {
    const items = await ctx.store.list();
    savedScroll.innerHTML = '';
    if (!items.length) {
      const e = document.createElement('div');
      e.style.cssText = `font-size:12px; opacity:.45; padding:4px 4px 0;`;
      e.textContent = 'No saved places yet. Click ★ to save one.';
      savedScroll.appendChild(e);
      return;
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt).forEach(({ key, value }) => {
      const row = savedRow(value, key);
      savedScroll.appendChild(row);
    });
  }

  function savedRow(place, key) {
    const row = document.createElement('div');
    row.style.cssText = `
      display:flex; align-items:center; gap:6px; padding:5px 6px; border-radius:6px;
      cursor:pointer; font-size:12px;
    `;
    row.onmouseenter = () => row.style.background = dark ? '#ffffff14' : '#0000000a';
    row.onmouseleave = () => row.style.background = '';

    const name = document.createElement('span');
    name.style.cssText = `flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;`;
    name.textContent = place.name || place.display_name;

    const del = document.createElement('button');
    del.textContent = '✕';
    del.title = 'Remove';
    del.style.cssText = `
      background:none; border:none; cursor:pointer; font-size:11px;
      color:${colors.down}; padding:0 2px; opacity:.7;
    `;
    del.onclick = async (e) => {
      e.stopPropagation();
      await ctx.store.delete(key);
      renderSaved();
    };

    row.append(name, del);
    row.onclick = () => flyTo(place);
    return row;
  }

  function flyTo(place) {
    const lat = Number(place.lat);
    const lon = Number(place.lon);
    const bb = place.boundingbox;
    markersLayer.clearLayers();
    const m = L.marker([lat, lon]).addTo(markersLayer);
    m.bindPopup(`<b>${place.name || place.display_name}</b><br><small>${place.display_name}</small>`).openPopup();
    if (bb) {
      map.fitBounds([[Number(bb[0]), Number(bb[2])], [Number(bb[1]), Number(bb[3])]], { padding: [30, 30] });
    } else {
      map.setView([lat, lon], 14);
    }
  }

  await renderSaved();

  // ── search logic ──────────────────────────────────────────────────────────
  async function doSearch() {
    const q = input.value.trim();
    if (!q) return;
    ctx.setState({ lastQuery: q });
    statusMsg.textContent = 'Searching…';
    resultsScroll.innerHTML = '';
    resultsScroll.appendChild(statusMsg);

    let results;
    try {
      const r = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=8&addressdetails=1`,
        headers: { 'Accept-Language': 'en' },
        cacheSeconds: 300,
      });
      if (r.status !== 200) {
        statusMsg.textContent = `Error ${r.status}: ${r.text?.slice(0, 120) || 'request failed'}`;
        return;
      }
      results = r.data;
    } catch (err) {
      statusMsg.textContent = 'Search failed: ' + (err.message || err);
      return;
    }

    resultsScroll.innerHTML = '';
    markersLayer.clearLayers();

    if (!results || results.length === 0) {
      statusMsg.textContent = `No results for "${q}".`;
      resultsScroll.appendChild(statusMsg);
      return;
    }

    // add all markers
    const bounds = [];
    results.forEach((hit, i) => {
      const lat = Number(hit.lat);
      const lon = Number(hit.lon);
      bounds.push([lat, lon]);
      const m = L.marker([lat, lon]).addTo(markersLayer);
      m.bindPopup(`<b>${hit.name || hit.display_name}</b><br><small>${hit.display_name}</small>`);
      const card = resultCard(hit, i, m);
      resultsScroll.appendChild(card);
    });

    if (bounds.length === 1) {
      map.setView(bounds[0], 13);
    } else {
      map.fitBounds(bounds, { padding: [30, 30] });
    }
  }

  function typeLabel(hit) {
    const cat = hit.category || hit.addresstype || '';
    const typ = hit.type || '';
    if (cat && typ && cat !== typ) return `${cat} › ${typ}`;
    return cat || typ || 'place';
  }

  function resultCard(hit, index, marker) {
    const card = document.createElement('div');
    card.style.cssText = `
      padding:10px 10px 8px; margin-bottom:6px; border-radius:8px;
      border:1px solid ${colors.grid}; cursor:pointer;
      background:${dark ? '#1e1e2e' : '#fafafa'};
      transition: box-shadow .15s;
    `;
    card.onmouseenter = () => card.style.boxShadow = `0 2px 8px ${colors.accent}44`;
    card.onmouseleave = () => card.style.boxShadow = '';

    const top = document.createElement('div');
    top.style.cssText = `display:flex; align-items:flex-start; gap:6px;`;

    const idx = document.createElement('span');
    idx.style.cssText = `
      min-width:20px; height:20px; border-radius:50%; display:flex;
      align-items:center; justify-content:center;
      background:${colors.accent}; color:#fff; font-size:11px; font-weight:700; margin-top:1px;
    `;
    idx.textContent = index + 1;

    const info = document.createElement('div');
    info.style.cssText = `flex:1; overflow:hidden;`;

    const nameEl = document.createElement('div');
    nameEl.style.cssText = `font-weight:600; font-size:13px; margin-bottom:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;`;
    nameEl.textContent = hit.name || hit.display_name;

    const typeEl = document.createElement('div');
    typeEl.style.cssText = `
      display:inline-block; font-size:10px; font-weight:700; text-transform:uppercase;
      letter-spacing:.05em; padding:1px 6px; border-radius:4px; margin-bottom:4px;
      background:${colors.accent}22; color:${colors.accent};
    `;
    typeEl.textContent = typeLabel(hit);

    const addrEl = document.createElement('div');
    addrEl.style.cssText = `font-size:11px; opacity:.6; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;`;
    addrEl.textContent = hit.display_name;

    info.append(nameEl, typeEl, addrEl);

    const saveBtn = document.createElement('button');
    saveBtn.title = 'Save to notebook';
    saveBtn.textContent = '☆';
    saveBtn.style.cssText = `
      background:none; border:none; cursor:pointer; font-size:16px;
      color:${colors.accent}; padding:0 2px; line-height:1;
    `;
    saveBtn.onclick = async (e) => {
      e.stopPropagation();
      await ctx.store.put('place:' + hit.place_id, {
        place_id: hit.place_id,
        name: hit.name || hit.display_name,
        display_name: hit.display_name,
        lat: hit.lat,
        lon: hit.lon,
        boundingbox: hit.boundingbox,
        category: hit.category,
        type: hit.type,
      });
      saveBtn.textContent = '★';
      saveBtn.style.color = '#f59e0b';
      await renderSaved();
    };

    top.append(idx, info, saveBtn);

    // lat/lon chip
    const coords = document.createElement('div');
    coords.style.cssText = `font-size:10px; opacity:.45; margin-top:4px; padding-left:26px;`;
    coords.textContent = `${Number(hit.lat).toFixed(5)}, ${Number(hit.lon).toFixed(5)}`;

    card.append(top, coords);

    // click → fly to + open popup
    card.onclick = () => {
      markersLayer.eachLayer(l => {
        if (l === marker) { l.openPopup(); }
      });
      const lat = Number(hit.lat);
      const lon = Number(hit.lon);
      const bb = hit.boundingbox;
      if (bb) {
        map.fitBounds([[Number(bb[0]), Number(bb[2])], [Number(bb[1]), Number(bb[3])]], { padding: [60, 60] });
      } else {
        map.setView([lat, lon], 15);
      }
    };

    return card;
  }

  btn.onclick = doSearch;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

  // auto-run last query on load
  if (ctx.state.lastQuery) doSearch();
}
