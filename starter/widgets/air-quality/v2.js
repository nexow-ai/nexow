export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const mount = ctx.mount;

  mount.innerHTML = `
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body, html { height: 100%; }
      #root {
        font-family: system-ui, sans-serif;
        background: ${colors.background};
        color: ${colors.text};
        height: 100%;
        display: flex;
        flex-direction: column;
        padding: 16px;
        gap: 12px;
        overflow: hidden;
      }
      #location-row {
        font-size: 12px;
        opacity: 0.55;
        letter-spacing: 0.04em;
        text-transform: uppercase;
      }
      #hero {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }
      #aqi-number {
        font-size: clamp(64px, 14vw, 100px);
        font-weight: 800;
        line-height: 1;
        letter-spacing: -2px;
        transition: color 0.4s;
      }
      #aqi-label {
        font-size: clamp(13px, 2.5vw, 17px);
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        opacity: 0.9;
      }
      #aqi-desc {
        font-size: clamp(11px, 1.8vw, 13px);
        opacity: 0.6;
        text-align: center;
        max-width: 340px;
        line-height: 1.45;
        padding: 0 8px;
      }
      #driver-badge {
        font-size: 11px;
        font-weight: 600;
        background: rgba(128,128,128,0.12);
        border-radius: 20px;
        padding: 3px 10px;
        opacity: 0.8;
        letter-spacing: 0.03em;
      }
      #trend-wrap {
        position: relative;
        flex-shrink: 0;
        height: 56px;
      }
      #trend-canvas {
        width: 100%;
        height: 100%;
        display: block;
        border-radius: 8px;
      }
      #trend-label {
        position: absolute;
        bottom: 4px;
        right: 6px;
        font-size: 9px;
        opacity: 0.4;
        letter-spacing: 0.05em;
      }
      #pollutants {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
        gap: 8px;
        flex-shrink: 0;
      }
      .poll-card {
        background: rgba(128,128,128,0.08);
        border-radius: 10px;
        padding: 8px 10px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        position: relative;
        overflow: hidden;
      }
      .poll-card.driver {
        outline: 2px solid currentColor;
        outline-offset: -2px;
      }
      .poll-name {
        font-size: 10px;
        opacity: 0.55;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .poll-val {
        font-size: 18px;
        font-weight: 700;
        line-height: 1;
      }
      .poll-unit {
        font-size: 9px;
        opacity: 0.4;
        letter-spacing: 0.04em;
      }
      .poll-bar {
        height: 3px;
        border-radius: 2px;
        margin-top: 4px;
        background: rgba(128,128,128,0.15);
        overflow: hidden;
      }
      .poll-bar-fill {
        height: 100%;
        border-radius: 2px;
        transition: width 0.5s;
      }
      #status {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 100%;
        font-size: 13px;
        opacity: 0.5;
      }
    </style>
    <div id="root">
      <div id="status">Locating you…</div>
    </div>
  `;

  const root = mount.querySelector('#root');

  function aqiColor(aqi) {
    if (aqi <= 20)  return '#4ade80'; // Good
    if (aqi <= 40)  return '#a3e635'; // Fair
    if (aqi <= 60)  return '#facc15'; // Moderate
    if (aqi <= 80)  return '#fb923c'; // Poor
    if (aqi <= 100) return '#f87171'; // Very Poor
    return '#c084fc';                 // Extremely Poor
  }

  function aqiLabel(aqi) {
    if (aqi <= 20)  return 'Good';
    if (aqi <= 40)  return 'Fair';
    if (aqi <= 60)  return 'Moderate';
    if (aqi <= 80)  return 'Poor';
    if (aqi <= 100) return 'Very Poor';
    return 'Extremely Poor';
  }

  function aqiDesc(aqi) {
    if (aqi <= 20)  return 'Air quality is excellent. Enjoy outdoor activities freely.';
    if (aqi <= 40)  return 'Air quality is acceptable. Unusually sensitive people may be affected.';
    if (aqi <= 60)  return 'Sensitive groups may experience effects. Most people are fine.';
    if (aqi <= 80)  return 'Everyone may start to experience health effects outdoors.';
    if (aqi <= 100) return 'Health warnings for the entire population. Limit outdoor exertion.';
    return 'Emergency conditions. Serious risk for everyone — stay indoors.';
  }

  // Pollutant max reference values for the fill bar (μg/m³)
  const pollutantMeta = [
    { key: 'pm2_5',           aqiKey: 'european_aqi_pm2_5', label: 'PM₂.₅', max: 75 },
    { key: 'pm10',            aqiKey: 'european_aqi_pm10',  label: 'PM₁₀',  max: 150 },
    { key: 'ozone',           aqiKey: 'european_aqi_o3',    label: 'O₃',    max: 240 },
    { key: 'nitrogen_dioxide',aqiKey: 'european_aqi_no2',   label: 'NO₂',   max: 200 },
    { key: 'carbon_monoxide', aqiKey: null,                 label: 'CO',    max: 10000 },
  ];

  function setStatus(msg) {
    root.innerHTML = `<div id="status">${msg}</div>`;
  }

  // Get user location
  let lat, lon, locationName = 'Your location';
  try {
    const pos = await new Promise((res, rej) =>
      navigator.geolocation.getCurrentPosition(res, rej, { timeout: 8000 })
    );
    lat = pos.coords.latitude;
    lon = pos.coords.longitude;
  } catch {
    // Fallback to IP-based location
    setStatus('Getting location…');
    const ipRes = await ctx.data.http({ url: 'https://ipapi.co/json/', cacheSeconds: 300 });
    if (ipRes.status === 200 && ipRes.data?.latitude) {
      lat = ipRes.data.latitude;
      lon = ipRes.data.longitude;
      locationName = ipRes.data.city || 'Your location';
    } else {
      setStatus('⚠️ Could not determine location. Please allow location access.');
      return;
    }
  }

  setStatus('Fetching air quality…');

  // Reverse geocode for city name
  const geoRes = await ctx.data.http({
    url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`,
    cacheSeconds: 3600
  });
  if (geoRes.status === 200 && geoRes.data) {
    const a = geoRes.data.address || {};
    locationName = a.city || a.town || a.village || a.county || locationName;
  }

  // Fetch air quality: past 24h + 1 forecast hour
  const aqUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
    `&hourly=pm2_5,pm10,ozone,nitrogen_dioxide,carbon_monoxide,european_aqi,european_aqi_pm2_5,european_aqi_pm10,european_aqi_no2,european_aqi_o3` +
    `&timezone=auto&past_hours=24&forecast_hours=1`;

  const aqRes = await ctx.data.http({ url: aqUrl, cacheSeconds: 300 });
  if (aqRes.status !== 200 || !aqRes.data?.hourly) {
    setStatus(`⚠️ Air quality data unavailable: ${aqRes.data?.reason || aqRes.status}`);
    return;
  }

  const h = aqRes.data.hourly;
  const times = h.time;
  const aqiArr = h.european_aqi;

  // Find the latest non-null AQI index
  let nowIdx = aqiArr.length - 1;
  for (let i = aqiArr.length - 1; i >= 0; i--) {
    if (aqiArr[i] != null) { nowIdx = i; break; }
  }

  const currentAqi = aqiArr[nowIdx] ?? 0;

  // Identify dominant pollutant by sub-index
  const subIndices = [
    { label: 'PM₂.₅', value: h.european_aqi_pm2_5?.[nowIdx] ?? 0 },
    { label: 'PM₁₀',  value: h.european_aqi_pm10?.[nowIdx]  ?? 0 },
    { label: 'NO₂',   value: h.european_aqi_no2?.[nowIdx]   ?? 0 },
    { label: 'O₃',    value: h.european_aqi_o3?.[nowIdx]    ?? 0 },
  ];
  subIndices.sort((a, b) => b.value - a.value);
  const driver = subIndices[0];

  // Build colour
  const col = aqiColor(currentAqi);

  // Build the UI
  root.innerHTML = `
    <div id="location-row">📍 ${locationName}</div>
    <div id="hero">
      <div id="aqi-number" style="color:${col}">${Math.round(currentAqi)}</div>
      <div id="aqi-label" style="color:${col}">${aqiLabel(currentAqi)}</div>
      <div id="aqi-desc">${aqiDesc(currentAqi)}</div>
      <div id="driver-badge" style="color:${col}">Driven by ${driver.label} (sub-index ${driver.value})</div>
    </div>
    <div id="trend-wrap">
      <canvas id="trend-canvas"></canvas>
      <div id="trend-label">24-HOUR AQI</div>
    </div>
    <div id="pollutants"></div>
  `;

  // Draw trend sparkline
  const canvas = root.querySelector('#trend-canvas');
  function drawTrend() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.offsetWidth;
    const h2 = canvas.offsetHeight;
    canvas.width = w * dpr;
    canvas.height = h2 * dpr;
    const ctx2 = canvas.getContext('2d');
    ctx2.scale(dpr, dpr);

    // Only past 24 + now
    const slice = aqiArr.slice(0, nowIdx + 1).filter(v => v != null);
    const timeSlice = times.slice(0, nowIdx + 1);
    if (slice.length < 2) return;

    const minV = Math.min(...slice);
    const maxV = Math.max(...slice);
    const range = maxV - minV || 1;
    const pad = { l: 4, r: 4, t: 6, b: 6 };
    const cw = w - pad.l - pad.r;
    const ch = h2 - pad.t - pad.b;

    const xOf = i => pad.l + (i / (slice.length - 1)) * cw;
    const yOf = v => pad.t + (1 - (v - minV) / range) * ch;

    // Gradient fill
    const grad = ctx2.createLinearGradient(0, pad.t, 0, pad.t + ch);
    grad.addColorStop(0, col + 'aa');
    grad.addColorStop(1, col + '00');

    ctx2.beginPath();
    ctx2.moveTo(xOf(0), yOf(slice[0]));
    for (let i = 1; i < slice.length; i++) {
      const xm = (xOf(i - 1) + xOf(i)) / 2;
      ctx2.bezierCurveTo(xm, yOf(slice[i - 1]), xm, yOf(slice[i]), xOf(i), yOf(slice[i]));
    }
    ctx2.lineTo(xOf(slice.length - 1), h2 - pad.b);
    ctx2.lineTo(xOf(0), h2 - pad.b);
    ctx2.closePath();
    ctx2.fillStyle = grad;
    ctx2.fill();

    // Line
    ctx2.beginPath();
    ctx2.moveTo(xOf(0), yOf(slice[0]));
    for (let i = 1; i < slice.length; i++) {
      const xm = (xOf(i - 1) + xOf(i)) / 2;
      ctx2.bezierCurveTo(xm, yOf(slice[i - 1]), xm, yOf(slice[i]), xOf(i), yOf(slice[i]));
    }
    ctx2.strokeStyle = col;
    ctx2.lineWidth = 2;
    ctx2.stroke();

    // Hour ticks
    ctx2.fillStyle = colors.text + '33';
    for (let i = 0; i < slice.length; i += 4) {
      ctx2.fillRect(xOf(i), h2 - pad.b, 1, 3);
    }

    // Current dot
    const lx = xOf(slice.length - 1);
    const ly = yOf(slice[slice.length - 1]);
    ctx2.beginPath();
    ctx2.arc(lx, ly, 4, 0, Math.PI * 2);
    ctx2.fillStyle = col;
    ctx2.fill();
    ctx2.beginPath();
    ctx2.arc(lx, ly, 2, 0, Math.PI * 2);
    ctx2.fillStyle = colors.background;
    ctx2.fill();
  }

  // Wait for layout
  requestAnimationFrame(() => {
    drawTrend();
  });

  // Resize observer for trend
  const ro = new ResizeObserver(() => drawTrend());
  ro.observe(canvas);
  ctx.onCleanup(() => ro.disconnect());

  // Pollutant cards
  const pollGrid = root.querySelector('#pollutants');
  for (const pm of pollutantMeta) {
    const val = h[pm.key]?.[nowIdx];
    if (val == null) continue;
    const unit = aqRes.data.hourly_units?.[pm.key] || 'μg/m³';
    const pct = Math.min(100, (val / pm.max) * 100);
    const isDriver = pm.label === driver.label;
    const pColor = pm.aqiKey ? aqiColor(h[pm.aqiKey]?.[nowIdx] ?? 0) : aqiColor(Math.round(pct * 1.2));

    const card = document.createElement('div');
    card.className = 'poll-card' + (isDriver ? ' driver' : '');
    if (isDriver) card.style.color = col;
    card.innerHTML = `
      <div class="poll-name">${pm.label}${isDriver ? ' ★' : ''}</div>
      <div class="poll-val" style="color:${pColor}">${val % 1 === 0 ? val : val.toFixed(1)}</div>
      <div class="poll-unit">${unit}</div>
      <div class="poll-bar">
        <div class="poll-bar-fill" style="width:${pct.toFixed(1)}%;background:${pColor}"></div>
      </div>
    `;
    pollGrid.appendChild(card);
  }
}
