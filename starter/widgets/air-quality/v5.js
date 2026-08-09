export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── AQI colour scale (European AQI) ──────────────────────────────────────
  function aqiMeta(aqi) {
    if (aqi === null || aqi === undefined) return { label: 'Unknown', color: '#888', bg: '#88888822' };
    if (aqi <= 20)  return { label: 'Good',        color: '#50C878', bg: '#50C87822' };
    if (aqi <= 40)  return { label: 'Fair',         color: '#A8D500', bg: '#A8D50022' };
    if (aqi <= 60)  return { label: 'Moderate',     color: '#FFD700', bg: '#FFD70022' };
    if (aqi <= 80)  return { label: 'Poor',         color: '#FF8C00', bg: '#FF8C0022' };
    if (aqi <= 100) return { label: 'Very Poor',    color: '#FF4500', bg: '#FF450022' };
    return              { label: 'Extremely Poor', color: '#9B1B1B', bg: '#9B1B1B22' };
  }

  // ── Pollutant thresholds for "driving" detection ─────────────────────────
  const POLLUTANTS = [
    { key: 'pm2_5',            label: 'PM2.5',  unit: 'μg/m³', thresholds: [10, 20, 25, 50, 75] },
    { key: 'pm10',             label: 'PM10',   unit: 'μg/m³', thresholds: [20, 40, 50, 100, 150] },
    { key: 'ozone',            label: 'O₃',     unit: 'μg/m³', thresholds: [60, 100, 130, 240, 380] },
    { key: 'nitrogen_dioxide', label: 'NO₂',   unit: 'μg/m³', thresholds: [40, 90, 120, 230, 340] },
    { key: 'sulphur_dioxide',  label: 'SO₂',   unit: 'μg/m³', thresholds: [100, 200, 350, 500, 750] },
    { key: 'carbon_monoxide',  label: 'CO',     unit: 'μg/m³', thresholds: [4400, 9400, 12400, 15400, 30000] },
  ];

  function pollutantLevel(key, val) {
    const p = POLLUTANTS.find(p => p.key === key);
    if (!p || val === null || val === undefined) return 0;
    const t = p.thresholds;
    if (val <= t[0]) return 0;
    if (val <= t[1]) return 1;
    if (val <= t[2]) return 2;
    if (val <= t[3]) return 3;
    if (val <= t[4]) return 4;
    return 5;
  }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .aq-root { display: flex; flex-direction: column; height: 100%; padding: 16px;
               font-family: system-ui, sans-serif; color: ${colors.text};
               background: ${colors.background}; overflow-y: auto; }
    .aq-header { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
    .city-input { flex: 1; min-width: 120px; padding: 6px 10px; border-radius: 8px;
                  border: 1px solid ${colors.grid}; background: ${dark ? '#ffffff15' : '#00000010'};
                  color: ${colors.text}; font-size: 13px; outline: none; }
    .city-input:focus { border-color: ${colors.accent}; }
    .go-btn { padding: 6px 14px; border-radius: 8px; border: none; cursor: pointer;
              background: ${colors.accent}; color: #fff; font-size: 13px; font-weight: 600;
              white-space: nowrap; }
    .timestamp { font-size: 11px; color: ${colors.text}88; margin-top: 2px; }
    .aq-main { display: flex; flex-direction: column; align-items: center; padding: 8px 0 4px; }
    .aqi-number { font-size: clamp(56px, 14vw, 96px); font-weight: 800; line-height: 1;
                  transition: color 0.4s; }
    .aqi-label { font-size: clamp(16px, 4vw, 22px); font-weight: 700; margin-top: 4px; }
    .aqi-desc { font-size: 13px; color: ${colors.text}99; margin-top: 6px; text-align: center; max-width: 340px; }
    .driver-badge { font-size: 12px; font-weight: 600; margin-top: 8px; padding: 4px 12px;
                    border-radius: 20px; opacity: 0.9; }
    .trend-wrap { width: 100%; max-width: 360px; margin: 10px auto 2px; height: 48px; }
    .trend-wrap canvas { width: 100%; height: 100%; }
    .pollutants { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px;
                  width: 100%; margin-top: 10px; }
    .p-tile { border-radius: 10px; padding: 10px 10px 8px; text-align: center;
              border: 1px solid ${colors.grid}30; background: ${dark ? '#ffffff08' : '#00000006'}; }
    .p-label { font-size: 11px; font-weight: 600; color: ${colors.text}88; }
    .p-val { font-size: 20px; font-weight: 800; margin-top: 2px; }
    .p-unit { font-size: 10px; color: ${colors.text}66; margin-top: 1px; }
    .status-msg { text-align: center; padding: 40px 20px; color: ${colors.text}88; font-size: 14px; }
    .err-msg { text-align: center; padding: 40px 20px; color: #FF4500; font-size: 14px; }
  `;
  ctx.mount.appendChild(style);

  // ── Root layout ───────────────────────────────────────────────────────────
  const root = document.createElement('div');
  root.className = 'aq-root';
  ctx.mount.appendChild(root);

  // Header row: city input + button
  const header = document.createElement('div');
  header.className = 'aq-header';
  header.innerHTML = `
    <input class="city-input" id="cityInput" placeholder="Enter city…" />
    <button class="go-btn" id="goBtn">Go</button>
  `;
  root.appendChild(header);

  const tsEl = document.createElement('div');
  tsEl.className = 'timestamp';
  root.appendChild(tsEl);

  const bodyEl = document.createElement('div');
  root.appendChild(bodyEl);

  const cityInput = root.querySelector('#cityInput');
  const goBtn = root.querySelector('#goBtn');

  // ── AQI descriptions ──────────────────────────────────────────────────────
  const AQI_DESC = {
    'Good':           'Air quality is satisfactory. Enjoy outdoor activities.',
    'Fair':           'Acceptable air quality. Sensitive groups may notice mild effects.',
    'Moderate':       'Moderate air quality. Sensitive individuals should limit prolonged outdoor exertion.',
    'Poor':           'Poor air quality. Everyone may begin to experience health effects.',
    'Very Poor':      'Very poor air quality. Health warnings — avoid prolonged outdoor activity.',
    'Extremely Poor': 'Hazardous conditions. Avoid all outdoor activity if possible.',
  };

  // ── Draw sparkline ────────────────────────────────────────────────────────
  function drawSparkline(canvas, values, color) {
    const dpr = window.devicePixelRatio || 1;
    canvas.width  = canvas.offsetWidth  * dpr;
    canvas.height = canvas.offsetHeight * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    const W = canvas.offsetWidth, H = canvas.offsetHeight;
    const valid = values.filter(v => v !== null && v !== undefined);
    if (!valid.length) return;
    const min = Math.min(...valid), max = Math.max(...valid);
    const range = max - min || 1;
    const pad = 4;
    const pts = values.map((v, i) => ({
      x: pad + (i / (values.length - 1)) * (W - pad * 2),
      y: H - pad - ((( v ?? min) - min) / range) * (H - pad * 2),
    }));
    // Fill
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, color + '55');
    grad.addColorStop(1, color + '00');
    g.beginPath();
    g.moveTo(pts[0].x, H);
    pts.forEach(p => g.lineTo(p.x, p.y));
    g.lineTo(pts[pts.length - 1].x, H);
    g.closePath();
    g.fillStyle = grad;
    g.fill();
    // Line
    g.beginPath();
    pts.forEach((p, i) => i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y));
    g.strokeStyle = color;
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.stroke();
    // End dot
    const last = pts[pts.length - 1];
    g.beginPath();
    g.arc(last.x, last.y, 3, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
  }

  // ── Render data ───────────────────────────────────────────────────────────
  function renderData(cityName, aqData) {
    const hourly = aqData.hourly;
    const utcOffsetSec = aqData.utc_offset_seconds ?? 0;

    // Find current hour index using utc_offset_seconds
    // Local time at the location = UTC + utc_offset_seconds
    const nowUtcMs = Date.now();
    const nowLocalMs = nowUtcMs + utcOffsetSec * 1000;
    const nowLocalDate = new Date(nowLocalMs);
    // Build a local ISO-like string "YYYY-MM-DDTHH:00" to match the API time strings
    const pad2 = n => String(n).padStart(2, '0');
    const localHourStr =
      `${nowLocalDate.getUTCFullYear()}-${pad2(nowLocalDate.getUTCMonth() + 1)}-${pad2(nowLocalDate.getUTCDate())}` +
      `T${pad2(nowLocalDate.getUTCHours())}:00`;

    const times = hourly.time;
    let idx = times.indexOf(localHourStr);
    // If exact match not found, find the closest past hour
    if (idx === -1) {
      for (let i = times.length - 1; i >= 0; i--) {
        if (times[i] <= localHourStr) { idx = i; break; }
      }
    }
    if (idx === -1) idx = 0;

    const aqi     = hourly.european_aqi?.[idx] ?? null;
    const meta    = aqiMeta(aqi);
    const readingTimeStr = times[idx]; // e.g. "2026-08-09T14:00"

    // Format timestamp + age
    // Parse local time string as a wall-clock time, convert to UTC for display
    const [datePart, timePart] = readingTimeStr.split('T');
    const [yr, mo, dy] = datePart.split('-').map(Number);
    const [hr, mn] = timePart.split(':').map(Number);
    // Construct the UTC equivalent of this local time
    const readingUtcMs = Date.UTC(yr, mo - 1, dy, hr, mn) - utcOffsetSec * 1000;
    const readingDate  = new Date(readingUtcMs + utcOffsetSec * 1000); // back to local wall-clock for display
    const displayTime  = readingDate.toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    });
    const ageMs   = nowUtcMs - readingUtcMs;
    const ageMin  = Math.round(ageMs / 60000);
    let ageStr = '';
    if (ageMin >= 0 && ageMin < 24 * 60) {
      if (ageMin < 1)       ageStr = 'just now';
      else if (ageMin < 60) ageStr = `${ageMin} min ago`;
      else                  ageStr = `${Math.round(ageMin / 60)} hr ago`;
    }
    tsEl.textContent = `Reading from ${displayTime}${ageStr ? ' · ' + ageStr : ''}`;

    // Driving pollutant
    let driverLabel = null, driverLevel = -1;
    for (const p of POLLUTANTS) {
      const val = hourly[p.key]?.[idx];
      const lvl = pollutantLevel(p.key, val);
      if (lvl > driverLevel) { driverLevel = lvl; driverLabel = p.label; }
    }

    // 24h trend: find the 24 hours ending at idx
    const trendStart = Math.max(0, idx - 23);
    const trendValues = hourly.european_aqi?.slice(trendStart, idx + 1) ?? [];

    // Build body
    bodyEl.innerHTML = '';

    const main = document.createElement('div');
    main.className = 'aq-main';

    const numEl = document.createElement('div');
    numEl.className = 'aqi-number';
    numEl.style.color = meta.color;
    numEl.textContent = aqi !== null ? aqi : '—';
    main.appendChild(numEl);

    const lblEl = document.createElement('div');
    lblEl.className = 'aqi-label';
    lblEl.style.color = meta.color;
    lblEl.textContent = meta.label;
    main.appendChild(lblEl);

    const descEl = document.createElement('div');
    descEl.className = 'aqi-desc';
    descEl.textContent = AQI_DESC[meta.label] ?? '';
    main.appendChild(descEl);

    if (driverLabel && driverLevel >= 2) {
      const badge = document.createElement('div');
      badge.className = 'driver-badge';
      badge.style.background = meta.bg;
      badge.style.color = meta.color;
      badge.style.border = `1px solid ${meta.color}55`;
      badge.textContent = `↑ ${driverLabel} is the main contributor right now`;
      main.appendChild(badge);
    }

    // Sparkline
    if (trendValues.length > 1) {
      const tw = document.createElement('div');
      tw.className = 'trend-wrap';
      const canvas = document.createElement('canvas');
      tw.appendChild(canvas);
      main.appendChild(tw);
      requestAnimationFrame(() => drawSparkline(canvas, trendValues, meta.color));
    }

    bodyEl.appendChild(main);

    // Pollutant tiles
    const grid = document.createElement('div');
    grid.className = 'pollutants';
    for (const p of POLLUTANTS) {
      const val = hourly[p.key]?.[idx];
      const lvl = pollutantLevel(p.key, val);
      const tileColor = ['#50C878','#A8D500','#FFD700','#FF8C00','#FF4500','#9B1B1B'][lvl];
      const tile = document.createElement('div');
      tile.className = 'p-tile';
      tile.innerHTML = `
        <div class="p-label">${p.label}</div>
        <div class="p-val" style="color:${tileColor}">${val !== null && val !== undefined ? (val < 10 ? val.toFixed(1) : Math.round(val)) : '—'}</div>
        <div class="p-unit">${p.unit}</div>
      `;
      grid.appendChild(tile);
    }
    bodyEl.appendChild(grid);
  }

  // ── Geocode + fetch ───────────────────────────────────────────────────────
  async function loadCity(name) {
    bodyEl.innerHTML = `<div class="status-msg">Fetching air quality for <b>${name}</b>…</div>`;
    tsEl.textContent = '';
    try {
      const geoRes = await ctx.data.http({
        url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=en`,
        cacheSeconds: 300,
      });
      const hit = geoRes.data?.results?.[0];
      if (!hit) {
        bodyEl.innerHTML = `<div class="err-msg">City "${name}" not found. Try another name.</div>`;
        return;
      }
      const { latitude, longitude, name: cityName, country } = hit;
      cityInput.value = `${cityName}, ${country}`;

      const aqRes = await ctx.data.http({
        url: `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${latitude}&longitude=${longitude}` +
             `&hourly=pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide,european_aqi` +
             `&timezone=auto&past_days=1&forecast_days=1`,
        cacheSeconds: 300,
      });
      if (aqRes.status !== 200 || !aqRes.data?.hourly) {
        bodyEl.innerHTML = `<div class="err-msg">Air quality data unavailable (${aqRes.status}).</div>`;
        return;
      }
      ctx.setState({ city: name });
      renderData(`${cityName}, ${country}`, aqRes.data);
    } catch (e) {
      bodyEl.innerHTML = `<div class="err-msg">Error: ${e?.message ?? e}</div>`;
    }
  }

  // ── Try geolocation, fall back to saved city or London ───────────────────
  async function initLoad() {
    bodyEl.innerHTML = `<div class="status-msg">Detecting your location…</div>`;

    const tryCity = async (name) => {
      cityInput.value = name;
      await loadCity(name);
    };

    // 1. Try geolocation
    const geoLocate = () => new Promise((resolve) => {
      if (!navigator.geolocation) { resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        pos => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
        ()  => resolve(null),
        { timeout: 5000 }
      );
    });

    const pos = await geoLocate();
    if (pos) {
      try {
        bodyEl.innerHTML = `<div class="status-msg">Locating…</div>`;
        const rev = await ctx.data.http({
          url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
            // Open-Meteo geocoding doesn't do reverse — use nominatim
            'London'  // placeholder; we do reverse below
          )}&count=1&language=en`,
          cacheSeconds: 300,
        });
        // Actually do reverse geocoding via Nominatim
        const nomRes = await ctx.data.http({
          url: `https://nominatim.openstreetmap.org/reverse?lat=${pos.lat}&lon=${pos.lon}&format=json`,
          cacheSeconds: 3600,
          headers: { 'Accept-Language': 'en' },
        });
        const cityName =
          nomRes.data?.address?.city ||
          nomRes.data?.address?.town ||
          nomRes.data?.address?.village ||
          nomRes.data?.address?.county ||
          null;
        if (cityName) {
          await tryCity(cityName);
          return;
        }
      } catch (_) { /* fall through */ }
    }

    // 2. Try saved city
    const saved = ctx.state?.city;
    if (saved) { await tryCity(saved); return; }

    // 3. Fall back to London
    await tryCity('London');
  }

  // ── Wire up button ────────────────────────────────────────────────────────
  goBtn.addEventListener('click', () => {
    const val = cityInput.value.trim();
    if (val) loadCity(val);
  });
  cityInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const val = cityInput.value.trim(); if (val) loadCity(val); }
  });

  await initLoad();
}
