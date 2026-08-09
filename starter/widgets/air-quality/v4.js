export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: transparent; }
    #aq-root {
      font-family: system-ui, sans-serif;
      background: ${colors.background};
      color: ${colors.text};
      height: 100%;
      display: flex;
      flex-direction: column;
      padding: 14px 16px 10px;
      overflow: hidden;
    }
    #aq-header {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
    }
    #city-input {
      flex: 1;
      background: ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
      border-radius: 8px;
      color: ${colors.text};
      font-size: 13px;
      padding: 5px 10px;
      outline: none;
    }
    #city-input::placeholder { color: ${dark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.35)'}; }
    #go-btn {
      background: ${colors.accent};
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 5px 12px;
      font-size: 13px;
      cursor: pointer;
      white-space: nowrap;
    }
    #go-btn:hover { opacity: 0.85; }
    #timestamp {
      font-size: 11px;
      opacity: 0.5;
      margin-left: auto;
      white-space: nowrap;
    }
    #aq-body {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow: hidden;
    }
    #aqi-row {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    #aqi-number {
      font-size: 72px;
      font-weight: 800;
      line-height: 1;
      letter-spacing: -2px;
    }
    #aqi-info { display: flex; flex-direction: column; gap: 3px; }
    #aqi-label { font-size: 20px; font-weight: 700; }
    #aqi-desc { font-size: 12px; opacity: 0.7; max-width: 220px; line-height: 1.4; }
    #driver-line {
      font-size: 12px;
      opacity: 0.75;
      font-style: italic;
    }
    #trend-wrap {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    #trend-label { font-size: 10px; opacity: 0.45; letter-spacing: 0.5px; text-transform: uppercase; }
    #trend-canvas {
      width: 100%;
      height: 44px;
      border-radius: 6px;
    }
    #pollutants {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
      gap: 6px;
      margin-top: 2px;
    }
    .pol-card {
      background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)'};
      border-radius: 8px;
      padding: 7px 10px;
    }
    .pol-name { font-size: 10px; opacity: 0.5; text-transform: uppercase; letter-spacing: 0.5px; }
    .pol-value { font-size: 16px; font-weight: 700; margin-top: 1px; }
    .pol-unit { font-size: 9px; opacity: 0.45; }
    .pol-driver { outline: 2px solid ${colors.accent}; }
    #msg {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      opacity: 0.6;
      text-align: center;
    }
  `;
  document.head.appendChild(style);

  // ── DOM ───────────────────────────────────────────────────────────────────
  const root = document.createElement('div');
  root.id = 'aq-root';
  ctx.mount.appendChild(root);

  // header: input + button + timestamp
  const header = document.createElement('div');
  header.id = 'aq-header';
  const input = document.createElement('input');
  input.id = 'city-input';
  input.placeholder = 'Search city…';
  const goBtn = document.createElement('button');
  goBtn.id = 'go-btn';
  goBtn.textContent = 'Go';
  const timestamp = document.createElement('span');
  timestamp.id = 'timestamp';
  header.append(input, goBtn, timestamp);
  root.appendChild(header);

  // body
  const body = document.createElement('div');
  body.id = 'aq-body';
  root.appendChild(body);

  const msg = document.createElement('div');
  msg.id = 'msg';
  msg.textContent = 'Detecting your location…';
  body.appendChild(msg);

  // ── AQI colour / label helpers ────────────────────────────────────────────
  // European AQI: 0-20 Good, 20-40 Fair, 40-60 Moderate, 60-80 Poor, 80-100 Very Poor, >100 Extremely Poor
  function aqiMeta(aqi) {
    if (aqi <= 20) return { label: 'Good',            color: '#00c853', desc: 'Air quality is excellent. Enjoy outdoor activities.' };
    if (aqi <= 40) return { label: 'Fair',            color: '#aeea00', desc: 'Air quality is acceptable. Unusually sensitive people should limit prolonged outdoor exertion.' };
    if (aqi <= 60) return { label: 'Moderate',        color: '#ffd600', desc: 'Sensitive groups may experience health effects. Most people are not affected.' };
    if (aqi <= 80) return { label: 'Poor',            color: '#ff6d00', desc: 'Everyone may begin to experience health effects; sensitive groups may experience more serious effects.' };
    if (aqi <= 100) return { label: 'Very Poor',      color: '#dd2c00', desc: 'Health warnings of emergency conditions. The entire population is more likely to be affected.' };
    return { label: 'Extremely Poor', color: '#7b1fa2', desc: 'Health alert: everyone may experience serious health effects. Avoid all outdoor exertion.' };
  }

  // Identify which pollutant is driving (biggest contribution relative to thresholds)
  // EU AQI sub-index thresholds (approximate per pollutant, mapping to same 0-500 scale)
  function driverPollutant(pm25, pm10, o3, no2) {
    // Normalise each to 0-100 against "Poor" boundary
    const scores = {
      'PM2.5': pm25 != null ? pm25 / 25 : 0,     // 25 µg/m³ ~ AQI 80
      'PM10':  pm10 != null ? pm10 / 50 : 0,      // 50 µg/m³ ~ AQI 80
      'Ozone': o3   != null ? o3   / 180 : 0,     // 180 µg/m³ ~ AQI 80
      'NO₂':   no2  != null ? no2  / 200 : 0,     // 200 µg/m³ ~ AQI 80
    };
    return Object.entries(scores).sort((a, b) => b[1] - a[1])[0][0];
  }

  // ── Trend canvas ──────────────────────────────────────────────────────────
  function drawTrend(canvas, values, currentIdx) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || canvas.offsetWidth || 300;
    const h = canvas.clientHeight || 44;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx2 = canvas.getContext('2d');
    ctx2.scale(dpr, dpr);

    const valid = values.filter(v => v != null);
    if (!valid.length) return;
    const min = Math.min(...valid) * 0.9;
    const max = Math.max(...valid) * 1.1 || 1;
    const n = values.length;

    const xOf = i => (i / (n - 1)) * w;
    const yOf = v => h - ((v - min) / (max - min)) * h * 0.85 - h * 0.05;

    // gradient fill
    const grad = ctx2.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(100,160,255,0.35)');
    grad.addColorStop(1, 'rgba(100,160,255,0.02)');
    ctx2.beginPath();
    let started = false;
    for (let i = 0; i < n; i++) {
      if (values[i] == null) continue;
      const x = xOf(i), y = yOf(values[i]);
      if (!started) { ctx2.moveTo(x, h); ctx2.lineTo(x, y); started = true; }
      else ctx2.lineTo(x, y);
    }
    ctx2.lineTo(xOf(n - 1), h);
    ctx2.closePath();
    ctx2.fillStyle = grad;
    ctx2.fill();

    // line
    ctx2.beginPath();
    started = false;
    for (let i = 0; i < n; i++) {
      if (values[i] == null) continue;
      const x = xOf(i), y = yOf(values[i]);
      if (!started) { ctx2.moveTo(x, y); started = true; }
      else ctx2.lineTo(x, y);
    }
    ctx2.strokeStyle = 'rgba(100,160,255,0.9)';
    ctx2.lineWidth = 2;
    ctx2.lineJoin = 'round';
    ctx2.stroke();

    // current dot
    if (currentIdx >= 0 && currentIdx < n && values[currentIdx] != null) {
      ctx2.beginPath();
      ctx2.arc(xOf(currentIdx), yOf(values[currentIdx]), 4, 0, Math.PI * 2);
      ctx2.fillStyle = '#64a0ff';
      ctx2.fill();
    }
  }

  // ── Render AQ data ────────────────────────────────────────────────────────
  function renderData(aqData, cityName) {
    body.innerHTML = '';
    timestamp.textContent = '';

    const h = aqData.hourly;
    const times = h.time;
    const aqiArr = h.european_aqi;
    const pm25Arr = h.pm2_5;
    const pm10Arr = h.pm10;
    const ozoneArr = h.ozone;
    const no2Arr = h.nitrogen_dioxide;
    const coArr = h.carbon_monoxide;

    // Find the most recent non-null AQI index
    const now = new Date();
    // times are local ISO without offset; find closest past hour
    let currentIdx = -1;
    for (let i = times.length - 1; i >= 0; i--) {
      if (aqiArr[i] != null) { currentIdx = i; break; }
    }
    // prefer the index whose time string is closest to now but not future
    const nowStr = now.toISOString().slice(0, 13); // "2026-08-09T10"
    for (let i = times.length - 1; i >= 0; i--) {
      if (aqiArr[i] != null && times[i].slice(0, 13) <= nowStr) {
        currentIdx = i; break;
      }
    }
    if (currentIdx < 0) {
      msg.textContent = 'No data available for this location.';
      body.appendChild(msg);
      return;
    }

    const aqi = aqiArr[currentIdx];
    const meta = aqiMeta(aqi);
    const readingTime = times[currentIdx]; // local ISO e.g. "2026-08-09T10:00"
    const timeLabel = readingTime.replace('T', ' ').slice(0, 16);
    timestamp.textContent = `⏱ ${timeLabel}`;

    // last 24 hours of AQI for trend
    const trendStart = Math.max(0, currentIdx - 23);
    const trendValues = aqiArr.slice(trendStart, currentIdx + 1);

    // driver
    const pm25 = pm25Arr[currentIdx];
    const pm10 = pm10Arr[currentIdx];
    const o3 = ozoneArr[currentIdx];
    const no2 = no2Arr[currentIdx];
    const co = coArr ? coArr[currentIdx] : null;
    const driver = driverPollutant(pm25, pm10, o3, no2);

    // ── AQI big number row
    const aqiRow = document.createElement('div');
    aqiRow.id = 'aqi-row';

    const aqiNum = document.createElement('div');
    aqiNum.id = 'aqi-number';
    aqiNum.style.color = meta.color;
    aqiNum.textContent = aqi;

    const aqiInfo = document.createElement('div');
    aqiInfo.id = 'aqi-info';

    const aqiLabel = document.createElement('div');
    aqiLabel.id = 'aqi-label';
    aqiLabel.style.color = meta.color;
    aqiLabel.textContent = meta.label;

    const aqiDesc = document.createElement('div');
    aqiDesc.id = 'aqi-desc';
    aqiDesc.textContent = meta.desc;

    const driverLine = document.createElement('div');
    driverLine.id = 'driver-line';
    driverLine.textContent = `↑ Driven by ${driver}`;

    aqiInfo.append(aqiLabel, aqiDesc, driverLine);
    aqiRow.append(aqiNum, aqiInfo);
    body.appendChild(aqiRow);

    // ── Trend
    const trendWrap = document.createElement('div');
    trendWrap.id = 'trend-wrap';
    const trendLabel = document.createElement('div');
    trendLabel.id = 'trend-label';
    trendLabel.textContent = 'European AQI — last 24 h';
    const canvas = document.createElement('canvas');
    canvas.id = 'trend-canvas';
    trendWrap.append(trendLabel, canvas);
    body.appendChild(trendWrap);

    // draw after layout
    requestAnimationFrame(() => drawTrend(canvas, trendValues, trendValues.length - 1));

    // ── Pollutants
    const pollutants = document.createElement('div');
    pollutants.id = 'pollutants';

    const polList = [
      { key: 'PM2.5', value: pm25, unit: 'μg/m³' },
      { key: 'PM10',  value: pm10, unit: 'μg/m³' },
      { key: 'Ozone', value: o3,   unit: 'μg/m³' },
      { key: 'NO₂',   value: no2,  unit: 'μg/m³' },
      { key: 'CO',    value: co,   unit: 'μg/m³' },
    ];

    for (const { key, value, unit } of polList) {
      if (value == null) continue;
      const card = document.createElement('div');
      card.className = 'pol-card' + (key === driver ? ' pol-driver' : '');
      const nameEl = document.createElement('div');
      nameEl.className = 'pol-name';
      nameEl.textContent = key;
      const valEl = document.createElement('div');
      valEl.className = 'pol-value';
      valEl.textContent = value.toFixed(1);
      const unitEl = document.createElement('div');
      unitEl.className = 'pol-unit';
      unitEl.textContent = unit;
      card.append(nameEl, valEl, unitEl);
      pollutants.appendChild(card);
    }
    body.appendChild(pollutants);
  }

  // ── Load AQ for coords ────────────────────────────────────────────────────
  async function loadForCoords(lat, lon, cityName) {
    msg.textContent = `Loading air quality for ${cityName}…`;
    body.innerHTML = '';
    body.appendChild(msg);

    const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&hourly=pm2_5,pm10,ozone,nitrogen_dioxide,carbon_monoxide,european_aqi&timezone=auto&past_days=1&forecast_days=1`;
    const res = await ctx.data.http({ url, cacheSeconds: 300 });
    if (res.status !== 200) {
      msg.textContent = `Error ${res.status}: could not load air quality data.`;
      return;
    }
    renderData(res.data, cityName);
  }

  // ── Geocode city name → coords ────────────────────────────────────────────
  async function geocodeCity(name) {
    const res = await ctx.data.http({
      url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=en`,
      cacheSeconds: 300
    });
    if (res.status !== 200 || !res.data?.results?.length) return null;
    const r = res.data.results[0];
    return { lat: r.latitude, lon: r.longitude, city: r.name + (r.country ? `, ${r.country}` : '') };
  }

  // ── Search handler ────────────────────────────────────────────────────────
  async function handleSearch() {
    const name = input.value.trim();
    if (!name) return;
    const geo = await geocodeCity(name);
    if (!geo) {
      msg.textContent = `Could not find "${name}". Try another city name.`;
      body.innerHTML = '';
      body.appendChild(msg);
      timestamp.textContent = '';
      return;
    }
    ctx.setState({ lat: geo.lat, lon: geo.lon, city: geo.city });
    input.value = geo.city;
    await loadForCoords(geo.lat, geo.lon, geo.city);
  }

  goBtn.addEventListener('click', handleSearch);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') handleSearch(); });

  // ── Initial load: saved state → geolocation → London fallback ─────────────
  const saved = ctx.state;
  if (saved.lat && saved.lon && saved.city) {
    input.value = saved.city;
    await loadForCoords(saved.lat, saved.lon, saved.city);
  } else {
    // Try browser geolocation
    let located = false;
    try {
      const pos = await new Promise((resolve, reject) => {
        if (!navigator.geolocation) return reject(new Error('no geo'));
        navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 5000 });
      });
      const { latitude: lat, longitude: lon } = pos.coords;
      // Reverse geocode via Open-Meteo geocoding (search nearby)
      // Fall back to just using coords with a generic label
      const revRes = await ctx.data.http({
        url: `https://geocoding-api.open-meteo.com/v1/search?name=&count=1&language=en&latitude=${lat}&longitude=${lon}`,
        cacheSeconds: 300
      });
      // Open-Meteo geocoding doesn't support reverse, so use Nominatim via http
      const nomRes = await ctx.data.http({
        url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`,
        cacheSeconds: 300,
        headers: { 'Accept-Language': 'en' }
      });
      let city = 'Your location';
      if (nomRes.status === 200 && nomRes.data?.address) {
        const a = nomRes.data.address;
        city = a.city || a.town || a.village || a.county || a.state || 'Your location';
        if (a.country) city += `, ${a.country}`;
      }
      ctx.setState({ lat, lon, city });
      input.value = city;
      located = true;
      await loadForCoords(lat, lon, city);
    } catch (e) {
      located = false;
    }

    if (!located) {
      // Fallback: London
      const fallbackCity = 'London, United Kingdom';
      const geo = await geocodeCity('London');
      if (geo) {
        ctx.setState({ lat: geo.lat, lon: geo.lon, city: fallbackCity });
        input.value = fallbackCity;
        await loadForCoords(geo.lat, geo.lon, fallbackCity);
      } else {
        msg.textContent = 'Could not load air quality data. Enter a city above.';
        body.innerHTML = '';
        body.appendChild(msg);
      }
    }
  }
}
