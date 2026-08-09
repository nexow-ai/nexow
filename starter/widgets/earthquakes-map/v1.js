export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:' + colors.background;

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'position:absolute;inset:0;';
  ctx.mount.appendChild(mapDiv);

  // Legend overlay
  const legend = document.createElement('div');
  legend.style.cssText = `
    position:absolute;bottom:28px;right:10px;z-index:1000;
    background:${dark ? 'rgba(20,20,30,0.85)' : 'rgba(255,255,255,0.9)'};
    color:${colors.text};border-radius:8px;padding:10px 14px;
    font:13px/1.5 system-ui,sans-serif;pointer-events:none;
    box-shadow:0 2px 8px rgba(0,0,0,.35);
  `;
  legend.innerHTML = `
    <div style="font-weight:600;margin-bottom:6px;">Magnitude</div>
    ${[
      ['≥ 7', '#d7191c'],
      ['5 – 7', '#e85d04'],
      ['3 – 5', '#f4a261'],
      ['1 – 3', '#2196f3'],
      ['< 1',  '#90caf9'],
    ].map(([label, color]) =>
      `<div style="display:flex;align-items:center;gap:6px;">
         <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:${color};opacity:.85;flex-shrink:0;"></span>
         <span>${label}</span>
       </div>`
    ).join('')}
    <div style="margin-top:8px;font-size:11px;opacity:.6;">Circle size ∝ magnitude</div>
  `;
  ctx.mount.appendChild(legend);

  // Count badge
  const badge = document.createElement('div');
  badge.style.cssText = `
    position:absolute;top:10px;left:50%;transform:translateX(-50%);z-index:1000;
    background:${dark ? 'rgba(20,20,30,0.85)' : 'rgba(255,255,255,0.9)'};
    color:${colors.text};border-radius:20px;padding:5px 14px;
    font:13px/1.5 system-ui,sans-serif;pointer-events:none;
    box-shadow:0 2px 8px rgba(0,0,0,.3);white-space:nowrap;
  `;
  badge.textContent = 'Loading earthquakes…';
  ctx.mount.appendChild(badge);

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

  const tiles = L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl('dataviz')));

  // Responsive resize
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── Colour + size helpers ─────────────────────────────────────────────────
  function magColor(mag) {
    if (mag >= 7)  return '#d7191c';
    if (mag >= 5)  return '#e85d04';
    if (mag >= 3)  return '#f4a261';
    if (mag >= 1)  return '#2196f3';
    return '#90caf9';
  }

  function magRadius(mag) {
    // Exponential scale; minimum 4 000 m so tiny quakes are still visible
    return Math.max(4000, Math.pow(2, mag) * 1200);
  }

  // ── Data fetch + render ───────────────────────────────────────────────────
  let circleLayer = L.layerGroup().addTo(map);
  let pollTimer = null;

  async function loadQuakes() {
    const url = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson';
    const res = await ctx.data.http({ url, cacheSeconds: 60 });

    if (res.status !== 200 || !res.data) {
      badge.textContent = `Error loading earthquakes (HTTP ${res.status})`;
      return;
    }

    const features = res.data.features || [];
    badge.textContent = `${features.length.toLocaleString()} earthquakes · last 24 h · updates every 60 s`;

    // Clear old circles
    circleLayer.clearLayers();

    // Sort so large quakes render on top
    features.sort((a, b) => (a.properties.mag || 0) - (b.properties.mag || 0));

    features.forEach(f => {
      const coords = f.geometry?.coordinates;
      if (!coords) return;
      const [lon, lat, depth] = coords;
      const mag  = f.properties.mag;
      const mag0 = mag ?? 0;
      const place = f.properties.place || 'Unknown location';
      const time  = new Date(f.properties.time).toUTCString();
      const color = magColor(mag0);
      const radius = magRadius(mag0);

      const circle = L.circle([lat, lon], {
        radius,
        color,
        fillColor: color,
        fillOpacity: 0.55,
        weight: 1,
        opacity: 0.8,
      });

      circle.bindPopup(`
        <div style="font:13px/1.5 system-ui,sans-serif;min-width:200px;">
          <div style="font-weight:700;font-size:15px;margin-bottom:4px;">
            M ${mag != null ? mag.toFixed(1) : '?'}
          </div>
          <div>${place}</div>
          <div style="margin-top:4px;opacity:.7;font-size:11px;">${time}</div>
          <div style="opacity:.7;font-size:11px;">Depth: ${depth != null ? depth.toFixed(1) + ' km' : '?'}</div>
          ${f.properties.tsunami ? '<div style="color:#d7191c;font-weight:600;margin-top:4px;">⚠ Tsunami alert</div>' : ''}
          <a href="${f.properties.url}" target="_blank"
             style="display:inline-block;margin-top:6px;font-size:11px;color:#2196f3;">
            USGS details ↗
          </a>
        </div>
      `);

      circleLayer.addLayer(circle);
    });
  }

  // Initial load
  await loadQuakes();

  // Poll every 60 s
  pollTimer = setInterval(loadQuakes, 60_000);
  ctx.onCleanup(() => clearInterval(pollTimer));

  ctx.onCleanup(() => {
    map.remove();
    link.remove();
  });
}
