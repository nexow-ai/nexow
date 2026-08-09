export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Layout ---
  ctx.mount.style.cssText = 'display:flex;flex-direction:row;height:100%;overflow:hidden;background:' + colors.background;

  // Sidebar
  const sidebar = document.createElement('div');
  sidebar.style.cssText = `width:260px;min-width:200px;max-width:300px;display:flex;flex-direction:column;border-right:1px solid ${colors.grid};overflow:hidden;flex-shrink:0;`;

  const sidebarHeader = document.createElement('div');
  sidebarHeader.style.cssText = `padding:10px 12px 8px;font-size:12px;font-weight:700;color:${colors.text};letter-spacing:0.04em;text-transform:uppercase;border-bottom:1px solid ${colors.grid};opacity:0.7;flex-shrink:0;`;
  sidebarHeader.textContent = 'Earthquakes — Last 24h';

  const listEl = document.createElement('div');
  listEl.style.cssText = 'overflow-y:auto;flex:1;';

  sidebar.appendChild(sidebarHeader);
  sidebar.appendChild(listEl);

  // Map container
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'flex:1;min-width:0;height:100%;';

  ctx.mount.appendChild(sidebar);
  ctx.mount.appendChild(mapDiv);

  // Loading state
  listEl.innerHTML = `<div style="padding:16px;color:${colors.text};opacity:0.5;font-size:13px;">Loading…</div>`;

  // --- Leaflet ---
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
  L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);

  let circleLayer = L.layerGroup().addTo(map);
  let selectedRow = null;

  // --- Helpers ---
  function magColor(mag) {
    if (mag == null) return '#aaa';
    if (mag >= 7) return '#d32f2f';
    if (mag >= 6) return '#e64a19';
    if (mag >= 5) return '#f57c00';
    if (mag >= 4) return '#fbc02d';
    if (mag >= 3) return '#7cb342';
    if (mag >= 2) return '#0288d1';
    return '#607d8b';
  }

  function magRadius(mag) {
    if (mag == null) return 15000;
    return Math.max(Math.pow(2, mag) * 1200, 8000);
  }

  function timeAgo(ms) {
    const secs = Math.floor((Date.now() - ms) / 1000);
    if (secs < 60) return secs + 's ago';
    const mins = Math.floor(secs / 60);
    if (mins < 60) return mins + 'm ago';
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${hrs}h ${rem}m ago` : `${hrs}h ago`;
  }

  function popupHtml(props, coords) {
    const mag = props.mag != null ? props.mag.toFixed(1) : '?';
    const depth = coords[2] != null ? coords[2].toFixed(1) + ' km' : '?';
    const place = props.place || 'Unknown location';
    const ago = timeAgo(props.time);
    const color = magColor(props.mag);
    return `
      <div style="font-family:sans-serif;min-width:180px;">
        <div style="font-size:22px;font-weight:700;color:${color};margin-bottom:4px;">M ${mag}</div>
        <div style="font-size:13px;font-weight:600;margin-bottom:6px;line-height:1.3;">${place}</div>
        <div style="display:grid;grid-template-columns:auto 1fr;gap:3px 10px;font-size:12px;color:#555;">
          <span style="opacity:0.7">Depth</span><span>${depth}</span>
          <span style="opacity:0.7">When</span><span>${ago}</span>
        </div>
        <a href="${props.url}" target="_blank" style="display:inline-block;margin-top:8px;font-size:11px;color:#0288d1;text-decoration:none;">USGS details ↗</a>
      </div>`;
  }

  // --- Data fetch + render ---
  async function load() {
    const res = await ctx.data.http({
      url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson',
      cacheSeconds: 60,
    });

    if (res.status !== 200 || !res.data) {
      listEl.innerHTML = `<div style="padding:16px;color:${colors.down};font-size:13px;">Failed to load feed (status ${res.status})</div>`;
      return;
    }

    const features = res.data.features || [];
    if (!features.length) {
      listEl.innerHTML = `<div style="padding:16px;color:${colors.text};opacity:0.5;font-size:13px;">No earthquakes found.</div>`;
      return;
    }

    // Sort strongest first
    const sorted = [...features].sort((a, b) => (b.properties.mag ?? 0) - (a.properties.mag ?? 0));

    // Update header count
    sidebarHeader.textContent = `${sorted.length} Quakes — Last 24h`;

    // Rebuild circles
    circleLayer.clearLayers();
    const circleMap = {};

    features.forEach(f => {
      const coords = f.geometry.coordinates; // [lon, lat, depth]
      const props = f.properties;
      const circle = L.circle([coords[1], coords[0]], {
        radius: magRadius(props.mag),
        color: magColor(props.mag),
        fillColor: magColor(props.mag),
        fillOpacity: 0.45,
        weight: 1.2,
        opacity: 0.9,
      });
      circle.bindPopup(popupHtml(props, coords), { maxWidth: 240 });
      circle.addTo(circleLayer);
      circleMap[f.id] = { circle, coords, props };
    });

    // Rebuild sidebar list
    listEl.innerHTML = '';
    selectedRow = null;

    sorted.forEach(f => {
      const props = f.properties;
      const coords = f.geometry.coordinates;
      const mag = props.mag != null ? props.mag.toFixed(1) : '?';
      const color = magColor(props.mag);
      const ago = timeAgo(props.time);
      const place = props.place || 'Unknown location';

      const row = document.createElement('div');
      row.style.cssText = `
        display:flex;align-items:center;gap:10px;
        padding:8px 12px;cursor:pointer;border-bottom:1px solid ${colors.grid};
        transition:background 0.15s;
      `;

      row.innerHTML = `
        <div style="flex-shrink:0;width:38px;height:38px;border-radius:50%;background:${color};
          display:flex;align-items:center;justify-content:center;font-weight:700;
          font-size:13px;color:#fff;box-shadow:0 1px 4px rgba(0,0,0,0.3);">
          ${mag}
        </div>
        <div style="overflow:hidden;flex:1;min-width:0;">
          <div style="font-size:12px;font-weight:600;color:${colors.text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${place}</div>
          <div style="font-size:11px;color:${colors.text};opacity:0.55;margin-top:2px;">${ago}</div>
        </div>
      `;

      row.addEventListener('mouseenter', () => {
        row.style.background = dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)';
      });
      row.addEventListener('mouseleave', () => {
        if (selectedRow !== row) row.style.background = '';
      });

      row.addEventListener('click', () => {
        if (selectedRow) selectedRow.style.background = '';
        selectedRow = row;
        row.style.background = dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.08)';

        const lat = coords[1], lon = coords[0];
        map.flyTo([lat, lon], Math.min(8, Math.max(4, 2 + (props.mag || 0))), { duration: 1.0 });

        const entry = circleMap[f.id];
        if (entry) {
          setTimeout(() => entry.circle.openPopup(), 900);
        }
      });

      listEl.appendChild(row);
    });
  }

  await load();

  // Auto-refresh every 60s
  const timer = setInterval(load, 60000);
  ctx.onCleanup(() => {
    clearInterval(timer);
    map.remove();
    ro.disconnect();
  });
}
