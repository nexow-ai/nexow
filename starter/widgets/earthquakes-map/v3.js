export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Layout ---
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;background:' + colors.background + ';color:' + colors.text + ';font-family:sans-serif;';

  // Toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = 'display:flex;align-items:center;gap:12px;padding:8px 12px;border-bottom:1px solid ' + colors.grid + ';flex-shrink:0;flex-wrap:wrap;';

  const title = document.createElement('span');
  title.style.cssText = 'font-weight:700;font-size:14px;flex-shrink:0;';
  title.textContent = '🌍 Live Earthquakes';
  toolbar.appendChild(title);

  // Window buttons
  const windows = [
    { label: 'Last Hour', key: 'hour', feed: 'all_hour' },
    { label: 'Last 24h', key: 'day', feed: 'all_day' },
    { label: 'Last Week', key: 'week', feed: 2.5 },
  ];
  let currentWindow = ctx.state.window || 'day';

  const btnGroup = document.createElement('div');
  btnGroup.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';

  const btnEls = {};
  windows.forEach(w => {
    const btn = document.createElement('button');
    btn.textContent = w.label;
    btn.style.cssText = 'padding:4px 10px;border-radius:6px;border:1px solid ' + colors.grid + ';cursor:pointer;font-size:12px;font-weight:600;transition:all 0.15s;background:' + colors.background + ';color:' + colors.text + ';';
    btn.onclick = () => selectWindow(w.key);
    btnEls[w.key] = btn;
    btnGroup.appendChild(btn);
  });
  toolbar.appendChild(btnGroup);

  // Stats
  const stats = document.createElement('div');
  stats.style.cssText = 'display:flex;gap:16px;margin-left:auto;font-size:12px;flex-shrink:0;';

  const countEl = document.createElement('span');
  countEl.style.cssText = 'opacity:0.8;';
  const strongEl = document.createElement('span');
  strongEl.style.cssText = 'font-weight:700;';

  stats.appendChild(countEl);
  stats.appendChild(strongEl);
  toolbar.appendChild(stats);
  ctx.mount.appendChild(toolbar);

  // Body: sidebar + map
  const body = document.createElement('div');
  body.style.cssText = 'display:flex;flex:1;overflow:hidden;';
  ctx.mount.appendChild(body);

  // Sidebar
  const sidebar = document.createElement('div');
  sidebar.style.cssText = 'width:240px;flex-shrink:0;overflow-y:auto;border-right:1px solid ' + colors.grid + ';background:' + colors.background + ';';
  body.appendChild(sidebar);

  // Map container
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'flex:1;min-width:0;position:relative;';
  body.appendChild(mapDiv);

  // Loading overlay
  const loadingEl = document.createElement('div');
  loadingEl.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;z-index:999;background:' + colors.background + '99;font-size:14px;';
  loadingEl.textContent = 'Loading earthquakes…';
  mapDiv.appendChild(loadingEl);

  // --- Leaflet ---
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
  const tileLayer = L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => tileLayer.setUrl(ctx.map.tileUrl('dataviz')));

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(mapDiv);
  ctx.onCleanup(() => ro.disconnect());

  // Layer group for circles
  const layerGroup = L.layerGroup().addTo(map);

  // --- Helpers ---
  function magColor(mag) {
    if (mag === null || mag < 1) return '#60a5fa';
    if (mag < 2.5) return '#34d399';
    if (mag < 4)   return '#facc15';
    if (mag < 5)   return '#fb923c';
    if (mag < 6)   return '#f97316';
    if (mag < 7)   return '#ef4444';
    return '#b91c1c';
  }

  function magRadius(mag) {
    if (mag === null) return 15000;
    return Math.max(15000, Math.pow(2, mag) * 900);
  }

  function timeAgo(ms) {
    const s = Math.floor((Date.now() - ms) / 1000);
    if (s < 60) return s + 's ago';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60);
    const rm = m % 60;
    if (h < 24) return h + 'h ' + (rm > 0 ? rm + 'm ' : '') + 'ago';
    const d = Math.floor(h / 24);
    return d + 'd ' + (h % 24) + 'h ago';
  }

  function feedUrl(windowKey) {
    if (windowKey === 'week') {
      return 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson';
    }
    return `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_${windowKey}.geojson`;
  }

  // --- Render quakes ---
  let circleMap = {}; // id -> L.circle

  function renderQuakes(features) {
    layerGroup.clearLayers();
    circleMap = {};

    features.forEach(f => {
      const { mag, place, time, url } = f.properties;
      const [lon, lat, depth] = f.geometry.coordinates;
      const color = magColor(mag);

      const circle = L.circle([lat, lon], {
        radius: magRadius(mag),
        color,
        fillColor: color,
        fillOpacity: 0.55,
        weight: 1,
      });

      const magStr = mag !== null ? mag.toFixed(1) : '?';
      const depthStr = depth !== null ? depth.toFixed(1) + ' km' : '?';
      const placeStr = place || 'Unknown location';
      const agoStr = timeAgo(time);

      circle.bindPopup(`
        <div style="min-width:180px;font-family:sans-serif;font-size:13px;">
          <div style="font-size:18px;font-weight:800;color:${color};margin-bottom:4px;">M ${magStr}</div>
          <div style="margin-bottom:2px;"><b>📍</b> ${placeStr}</div>
          <div style="margin-bottom:2px;"><b>⬇️</b> Depth: ${depthStr}</div>
          <div style="margin-bottom:6px;"><b>🕐</b> ${agoStr}</div>
          <a href="${url}" target="_blank" style="color:#3b82f6;font-size:11px;">View on USGS ↗</a>
        </div>
      `);

      circle.addTo(layerGroup);
      circleMap[f.id] = { circle, lat, lon };
    });
  }

  function renderSidebar(features) {
    sidebar.innerHTML = '';

    if (!features.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:16px;font-size:13px;opacity:0.6;text-align:center;';
      empty.textContent = 'No earthquakes in this window.';
      sidebar.appendChild(empty);
      return;
    }

    features.forEach(f => {
      const { mag, place, time } = f.properties;
      const magStr = mag !== null ? mag.toFixed(1) : '?';
      const color = magColor(mag);
      const shortPlace = place ? (place.length > 30 ? place.slice(0, 28) + '…' : place) : 'Unknown';

      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid ' + colors.grid + ';cursor:pointer;transition:background 0.12s;';
      row.onmouseenter = () => row.style.background = colors.grid;
      row.onmouseleave = () => row.style.background = 'transparent';

      const badge = document.createElement('div');
      badge.style.cssText = `min-width:34px;height:34px;border-radius:50%;background:${color};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:11px;color:#fff;flex-shrink:0;`;
      badge.textContent = magStr;

      const info = document.createElement('div');
      info.style.cssText = 'flex:1;min-width:0;';

      const pname = document.createElement('div');
      pname.style.cssText = 'font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      pname.textContent = shortPlace;

      const ptime = document.createElement('div');
      ptime.style.cssText = 'font-size:10px;opacity:0.6;margin-top:2px;';
      ptime.textContent = timeAgo(time);

      info.appendChild(pname);
      info.appendChild(ptime);
      row.appendChild(badge);
      row.appendChild(info);

      row.onclick = () => {
        const entry = circleMap[f.id];
        if (!entry) return;
        map.flyTo([entry.lat, entry.lon], Math.min(8, Math.max(4, Math.round((mag || 2) + 2))), { duration: 0.8 });
        setTimeout(() => entry.circle.openPopup(), 850);
      };

      sidebar.appendChild(row);
    });
  }

  function updateStats(features) {
    const count = features.length;
    const maxMag = features.reduce((mx, f) => {
      const m = f.properties.mag;
      return (m !== null && m > mx) ? m : mx;
    }, -Infinity);

    countEl.textContent = `${count} quake${count !== 1 ? 's' : ''}`;
    strongEl.style.color = magColor(maxMag);
    strongEl.textContent = isFinite(maxMag) ? `Strongest: M ${maxMag.toFixed(1)}` : '';
  }

  function updateWindowButtons() {
    windows.forEach(w => {
      const btn = btnEls[w.key];
      const active = w.key === currentWindow;
      btn.style.background = active ? colors.accent : colors.background;
      btn.style.color = active ? '#fff' : colors.text;
      btn.style.borderColor = active ? colors.accent : colors.grid;
    });
  }

  // --- Fetch + render ---
  async function load() {
    loadingEl.style.display = 'flex';
    try {
      const url = feedUrl(currentWindow);
      const res = await ctx.data.http({ url, cacheSeconds: 60 });
      loadingEl.style.display = 'none';

      if (res.status !== 200 || !res.data) {
        sidebar.innerHTML = `<div style="padding:12px;font-size:12px;color:${colors.down}">Failed to load (status ${res.status})</div>`;
        return;
      }

      const features = (res.data.features || [])
        .filter(f => f.geometry && f.geometry.coordinates)
        .sort((a, b) => (b.properties.mag || 0) - (a.properties.mag || 0));

      renderQuakes(features);
      renderSidebar(features);
      updateStats(features);
    } catch (e) {
      loadingEl.style.display = 'none';
      sidebar.innerHTML = `<div style="padding:12px;font-size:12px;color:${colors.down}">Error: ${e.message}</div>`;
    }
  }

  function selectWindow(key) {
    currentWindow = key;
    ctx.setState({ window: key });
    updateWindowButtons();
    load();
  }

  updateWindowButtons();
  await load();

  // Poll every 60s
  const interval = setInterval(load, 60000);
  ctx.onCleanup(() => clearInterval(interval));

  ctx.onCleanup(() => {
    map.remove();
    link.remove();
  });
}
