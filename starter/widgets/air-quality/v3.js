export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Styles ---
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; }
    #aq-root {
      width: 100%; height: 100%;
      background: ${colors.background};
      color: ${colors.text};
      display: flex; flex-direction: column;
      overflow: hidden;
    }
    #aq-header {
      display: flex; align-items: center; gap: 8px;
      padding: 10px 14px 6px;
      flex-shrink: 0;
    }
    #city-input {
      flex: 1; min-width: 0;
      background: ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
      border-radius: 8px;
      color: ${colors.text};
      font-size: 13px;
      padding: 6px 10px;
      outline: none;
    }
    #city-input:focus { border-color: ${colors.accent}; }
    #go-btn {
      background: ${colors.accent};
      color: #fff; border: none; border-radius: 8px;
      padding: 6px 14px; font-size: 13px; font-weight: 600;
      cursor: pointer; flex-shrink: 0;
    }
    #go-btn:hover { opacity: 0.85; }
    #use-location-btn {
      background: transparent;
      border: 1px solid ${dark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.18)'};
      border-radius: 8px;
      color: ${colors.text};
      font-size: 12px; padding: 6px 10px;
      cursor: pointer; flex-shrink: 0; white-space: nowrap;
    }
    #use-location-btn:hover { border-color: ${colors.accent}; color: ${colors.accent}; }
    #aq-body {
      flex: 1; overflow-y: auto;
      padding: 4px 14px 12px;
      display: flex; flex-direction: column; gap: 10px;
    }
    #status-msg {
      flex: 1; display: flex; align-items: center; justify-content: center;
      font-size: 14px; opacity: 0.6; text-align: center; padding: 20px;
    }
    #location-line {
      font-size: 12px; opacity: 0.5; text-align: center; margin-top: -4px;
    }
    #timestamp-line {
      font-size: 11px; opacity: 0.45; text-align: center; margin-top: 2px;
    }
    #aqi-block {
      display: flex; flex-direction: column; align-items: center; gap: 4px;
    }
    #aqi-number {
      font-size: 72px; font-weight: 800; line-height: 1;
      letter-spacing: -2px;
    }
    #aqi-label {
      font-size: 17px; font-weight: 700;
    }
    #aqi-desc {
      font-size: 12px; opacity: 0.7; text-align: center; max-width: 280px; line-height: 1.4;
    }
    #aqi-bar-wrap {
      width: 100%; max-width: 320px; margin: 4px auto 0;
    }
    #aqi-bar {
      height: 8px; border-radius: 4px;
      background: linear-gradient(to right, #50c878, #a8d040, #ffd700, #ff8c00, #e0001a, #7b0051);
      position: relative;
    }
    #aqi-marker {
      position: absolute; top: -3px;
      width: 14px; height: 14px;
      border-radius: 50%; border: 2px solid ${colors.background};
      transform: translateX(-50%);
      transition: left 0.5s ease;
    }
    #dominant-banner {
      border-radius: 10px; padding: 8px 12px;
      font-size: 12px; line-height: 1.5;
      background: ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)'};
    }
    #dominant-banner strong { font-size: 13px; }
    #sparkline-wrap {
      width: 100%; max-width: 340px; margin: 0 auto;
    }
    #sparkline-wrap canvas { width: 100%; height: 60px; display: block; }
    #spark-labels {
      display: flex; justify-content: space-between;
      font-size: 10px; opacity: 0.4; margin-top: 2px;
    }
    #pollutants-grid {
      display: grid; grid-template-columns: 1fr 1fr 1fr;
      gap: 7px;
    }
    .poll-card {
      background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)'};
      border-radius: 10px; padding: 8px 10px;
      display: flex; flex-direction: column; gap: 2px;
      border: 1.5px solid transparent;
      transition: border-color 0.3s;
    }
    .poll-card.dominant { border-color: var(--aqi-color, ${colors.accent}); }
    .poll-name { font-size: 11px; font-weight: 700; opacity: 0.7; }
    .poll-val { font-size: 16px; font-weight: 800; }
    .poll-unit { font-size: 10px; opacity: 0.5; }
  `;
  document.head.appendChild(style);

  // --- DOM ---
  const root = document.createElement('div');
  root.id = 'aq-root';
  ctx.mount.appendChild(root);

  const header = document.createElement('div');
  header.id = 'aq-header';
  root.appendChild(header);

  const cityInput = document.createElement('input');
  cityInput.id = 'city-input';
  cityInput.type = 'text';
  cityInput.placeholder = 'Enter city name…';
  header.appendChild(cityInput);

  const goBtn = document.createElement('button');
  goBtn.id = 'go-btn';
  goBtn.textContent = 'Go';
  header.appendChild(goBtn);

  const locBtn = document.createElement('button');
  locBtn.id = 'use-location-btn';
  locBtn.textContent = '📍 My Location';
  header.appendChild(locBtn);

  const body = document.createElement('div');
  body.id = 'aq-body';
  root.appendChild(body);

  const statusMsg = document.createElement('div');
  statusMsg.id = 'status-msg';
  statusMsg.textContent = 'Enter a city or use your location.';
  body.appendChild(statusMsg);

  // --- AQI scale ---
  const AQI_SCALE = [
    { max: 20,  label: 'Good',           color: '#50c878', desc: 'Air quality is excellent. No health risk.' },
    { max: 40,  label: 'Fair',           color: '#a8d040', desc: 'Air quality is acceptable. Minor risk for very sensitive people.' },
    { max: 60,  label: 'Moderate',       color: '#ffd700', desc: 'Sensitive groups may experience effects. Most people are fine.' },
    { max: 80,  label: 'Poor',           color: '#ff8c00', desc: 'Health effects possible for everyone; sensitive groups at greater risk.' },
    { max: 100, label: 'Very Poor',      color: '#e0001a', desc: 'Health alert — everyone may experience more serious effects.' },
    { max: Infinity, label: 'Extremely Poor', color: '#7b0051', desc: 'Emergency health warning. Avoid all outdoor activity.' },
  ];

  function aqiMeta(val) {
    return AQI_SCALE.find(s => val <= s.max) || AQI_SCALE[AQI_SCALE.length - 1];
  }

  function markerPct(val) {
    const clamped = Math.min(val, 120);
    return Math.round((clamped / 120) * 100);
  }

  // pollutant definitions
  const POLLUTANTS = [
    { key: 'pm2_5',   label: 'PM₂.₅',  unit: 'µg/m³', weight: 2.5 },
    { key: 'pm10',    label: 'PM₁₀',   unit: 'µg/m³', weight: 1.0 },
    { key: 'ozone',   label: 'O₃',     unit: 'µg/m³', weight: 1.2 },
    { key: 'nitrogen_dioxide', label: 'NO₂', unit: 'µg/m³', weight: 1.1 },
    { key: 'sulphur_dioxide',  label: 'SO₂', unit: 'µg/m³', weight: 0.8 },
    { key: 'carbon_monoxide',  label: 'CO',  unit: 'µg/m³', weight: 0.05 },
  ];

  // --- State ---
  let currentLat = null, currentLon = null, currentCity = '';
  let refreshTimer = null;
  let sparkCanvas = null, sparkCtx2d = null;

  // Restore saved city
  const saved = ctx.state;
  if (saved.city) cityInput.value = saved.city;

  // --- Fetch & Render ---
  async function fetchAndRender(lat, lon, cityName) {
    currentLat = lat; currentLon = lon; currentCity = cityName;
    ctx.setState({ city: cityName, lat, lon });

    statusMsg.style.display = 'flex';
    statusMsg.textContent = `Loading air quality for ${cityName}…`;

    // clear old content (except statusMsg)
    [...body.children].forEach(c => { if (c !== statusMsg) c.remove(); });

    const hourlyVars = 'european_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide';
    const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&hourly=${hourlyVars}&timezone=auto`;

    const resp = await ctx.data.http({ url, cacheSeconds: 300 });
    if (resp.status !== 200) {
      statusMsg.textContent = `Error ${resp.status}: ${resp.data?.reason || resp.text}`;
      return;
    }

    const d = resp.data;
    const times = d.hourly?.time || [];
    const aqiArr = d.hourly?.european_aqi || [];

    // Find latest non-null index (up to now)
    const nowStr = new Date().toISOString().slice(0, 16);
    let idx = times.length - 1;
    for (let i = times.length - 1; i >= 0; i--) {
      if (times[i] <= nowStr && aqiArr[i] != null) { idx = i; break; }
    }

    const currentAQI = aqiArr[idx];
    if (currentAQI == null) {
      statusMsg.textContent = 'No current AQI data available.';
      return;
    }

    // Timestamp
    const readingTime = times[idx];
    const readingDate = new Date(readingTime);
    const timeStr = readingDate.toLocaleString(undefined, {
      month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });

    // Last 24h sparkline data (24 points ending at idx)
    const sparkStart = Math.max(0, idx - 23);
    const sparkTimes = times.slice(sparkStart, idx + 1);
    const sparkAQI   = aqiArr.slice(sparkStart, idx + 1);

    // Current pollutant values
    const pollVals = {};
    for (const p of POLLUTANTS) {
      const arr = d.hourly?.[p.key] || [];
      pollVals[p.key] = arr[idx] ?? null;
    }

    // Dominant pollutant = highest weighted normalized value
    let dominant = null, domScore = -1;
    for (const p of POLLUTANTS) {
      const v = pollVals[p.key];
      if (v != null) {
        const score = v * p.weight;
        if (score > domScore) { domScore = score; dominant = p; }
      }
    }

    const meta = aqiMeta(currentAQI);
    statusMsg.style.display = 'none';

    // ---- Location line ----
    const locLine = document.createElement('div');
    locLine.id = 'location-line';
    locLine.textContent = cityName;
    body.appendChild(locLine);

    // ---- Timestamp line ----
    const tsLine = document.createElement('div');
    tsLine.id = 'timestamp-line';
    tsLine.textContent = `Reading taken: ${timeStr}`;
    body.appendChild(tsLine);

    // ---- AQI block ----
    const aqiBlock = document.createElement('div');
    aqiBlock.id = 'aqi-block';

    const aqiNum = document.createElement('div');
    aqiNum.id = 'aqi-number';
    aqiNum.textContent = Math.round(currentAQI);
    aqiNum.style.color = meta.color;

    const aqiLabel = document.createElement('div');
    aqiLabel.id = 'aqi-label';
    aqiLabel.textContent = meta.label;
    aqiLabel.style.color = meta.color;

    const aqiDesc = document.createElement('div');
    aqiDesc.id = 'aqi-desc';
    aqiDesc.textContent = meta.desc;

    // gradient bar
    const barWrap = document.createElement('div');
    barWrap.id = 'aqi-bar-wrap';
    const bar = document.createElement('div');
    bar.id = 'aqi-bar';
    const marker = document.createElement('div');
    marker.id = 'aqi-marker';
    marker.style.left = markerPct(currentAQI) + '%';
    marker.style.background = meta.color;
    bar.appendChild(marker);
    barWrap.appendChild(bar);

    aqiBlock.append(aqiNum, aqiLabel, aqiDesc, barWrap);
    body.appendChild(aqiBlock);

    // ---- Sparkline ----
    const sparkWrap = document.createElement('div');
    sparkWrap.id = 'sparkline-wrap';

    sparkCanvas = document.createElement('canvas');
    sparkCanvas.width = 340; sparkCanvas.height = 60;
    sparkCtx2d = sparkCanvas.getContext('2d');
    drawSparkline(sparkAQI);
    sparkWrap.appendChild(sparkCanvas);

    // Hour labels: first, middle, last
    const sparkLabels = document.createElement('div');
    sparkLabels.id = 'spark-labels';
    const labelIdxs = [0, Math.floor(sparkTimes.length / 2), sparkTimes.length - 1];
    labelIdxs.forEach(li => {
      const span = document.createElement('span');
      const t = sparkTimes[li];
      if (t) {
        const d2 = new Date(t);
        span.textContent = d2.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
      }
      sparkLabels.appendChild(span);
    });
    sparkWrap.appendChild(sparkLabels);
    body.appendChild(sparkWrap);

    // ---- Dominant pollutant banner ----
    if (dominant) {
      const banner = document.createElement('div');
      banner.id = 'dominant-banner';
      const domVal = pollVals[dominant.key] != null ? pollVals[dominant.key].toFixed(1) : '—';
      banner.innerHTML = `<strong>⚠️ Driven by ${dominant.label}</strong><br>
        The main contributor to today's index is <strong>${dominant.label}</strong> at <strong>${domVal} ${dominant.unit}</strong>.`;
      banner.style.borderLeft = `3px solid ${meta.color}`;
      body.appendChild(banner);
    }

    // ---- Pollutant grid ----
    const grid = document.createElement('div');
    grid.id = 'pollutants-grid';
    root.style.setProperty('--aqi-color', meta.color);

    for (const p of POLLUTANTS) {
      const card = document.createElement('div');
      card.className = 'poll-card' + (dominant && p.key === dominant.key ? ' dominant' : '');
      const val = pollVals[p.key];

      const nameEl = document.createElement('div');
      nameEl.className = 'poll-name';
      nameEl.innerHTML = p.label;

      const valEl = document.createElement('div');
      valEl.className = 'poll-val';
      valEl.textContent = val != null ? val.toFixed(1) : '—';

      const unitEl = document.createElement('div');
      unitEl.className = 'poll-unit';
      unitEl.textContent = p.unit;

      card.append(nameEl, valEl, unitEl);
      grid.appendChild(card);
    }
    body.appendChild(grid);
  }

  function drawSparkline(data) {
    if (!sparkCtx2d || !sparkCanvas) return;
    const W = sparkCanvas.width, H = sparkCanvas.height;
    sparkCtx2d.clearRect(0, 0, W, H);

    const valid = data.filter(v => v != null);
    if (!valid.length) return;
    const mn = Math.min(...valid), mx = Math.max(...valid);
    const range = mx - mn || 1;

    const pts = data.map((v, i) => ({
      x: (i / Math.max(data.length - 1, 1)) * (W - 4) + 2,
      y: H - 6 - ((( v ?? mn) - mn) / range) * (H - 14)
    }));

    // gradient fill
    const grad = sparkCtx2d.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, colors.accent + '55');
    grad.addColorStop(1, colors.accent + '05');
    sparkCtx2d.beginPath();
    sparkCtx2d.moveTo(pts[0].x, H);
    pts.forEach(p => sparkCtx2d.lineTo(p.x, p.y));
    sparkCtx2d.lineTo(pts[pts.length - 1].x, H);
    sparkCtx2d.closePath();
    sparkCtx2d.fillStyle = grad;
    sparkCtx2d.fill();

    // line
    sparkCtx2d.beginPath();
    sparkCtx2d.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      const mx2 = (pts[i - 1].x + pts[i].x) / 2;
      sparkCtx2d.bezierCurveTo(mx2, pts[i - 1].y, mx2, pts[i].y, pts[i].x, pts[i].y);
    }
    sparkCtx2d.strokeStyle = colors.accent;
    sparkCtx2d.lineWidth = 2;
    sparkCtx2d.stroke();

    // end dot
    const last = pts[pts.length - 1];
    sparkCtx2d.beginPath();
    sparkCtx2d.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
    sparkCtx2d.fillStyle = colors.accent;
    sparkCtx2d.fill();
  }

  // --- Geocode & load ---
  async function loadCity(name) {
    if (!name.trim()) return;
    statusMsg.style.display = 'flex';
    statusMsg.textContent = `Searching for "${name}"…`;
    [...body.children].forEach(c => { if (c !== statusMsg) c.remove(); });

    const geoResp = await ctx.data.http({
      url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=en`,
      cacheSeconds: 300
    });
    const hit = geoResp.data?.results?.[0];
    if (!hit) {
      statusMsg.textContent = `Could not find "${name}". Try a different spelling.`;
      return;
    }
    const label = `${hit.name}${hit.admin1 ? ', ' + hit.admin1 : ''}, ${hit.country}`;
    cityInput.value = hit.name;
    await fetchAndRender(hit.latitude, hit.longitude, label);
  }

  async function loadMyLocation() {
    statusMsg.style.display = 'flex';
    statusMsg.textContent = 'Getting your location…';
    [...body.children].forEach(c => { if (c !== statusMsg) c.remove(); });

    if (!navigator.geolocation) {
      statusMsg.textContent = 'Geolocation not available in this browser.';
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        // reverse geocode via open-meteo geocoding (use lat/lon directly, name from reverse)
        const revResp = await ctx.data.http({
          url: `https://geocoding-api.open-meteo.com/v1/search?name=&latitude=${latitude}&longitude=${longitude}&count=1&language=en`,
          cacheSeconds: 300
        });
        // open-meteo geocoding doesn't do reverse — use coordinates as label
        const label = `${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°`;
        cityInput.value = '';
        ctx.setState({ city: label, lat: latitude, lon: longitude, isCoords: true });
        await fetchAndRender(latitude, longitude, label);
      },
      (err) => {
        statusMsg.textContent = `Location error: ${err.message}`;
      }
    );
  }

  // --- Events ---
  goBtn.addEventListener('click', () => loadCity(cityInput.value));
  cityInput.addEventListener('keydown', e => { if (e.key === 'Enter') loadCity(cityInput.value); });
  locBtn.addEventListener('click', loadMyLocation);

  // --- Auto-refresh every 10 min ---
  refreshTimer = setInterval(() => {
    if (currentLat != null) fetchAndRender(currentLat, currentLon, currentCity);
  }, 10 * 60 * 1000);
  ctx.onCleanup(() => clearInterval(refreshTimer));

  // --- Restore saved state ---
  if (saved.lat && saved.lon && saved.city) {
    await fetchAndRender(saved.lat, saved.lon, saved.city);
  } else if (saved.city && !saved.isCoords) {
    await loadCity(saved.city);
  }
}
