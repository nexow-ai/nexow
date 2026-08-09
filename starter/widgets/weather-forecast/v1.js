export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // WMO code → { label, emoji }
  const WMO = {
    0:  { label: 'Clear sky',       emoji: '☀️' },
    1:  { label: 'Mainly clear',    emoji: '🌤️' },
    2:  { label: 'Partly cloudy',   emoji: '⛅' },
    3:  { label: 'Overcast',        emoji: '☁️' },
    45: { label: 'Fog',             emoji: '🌫️' },
    48: { label: 'Icy fog',         emoji: '🌫️' },
    51: { label: 'Light drizzle',   emoji: '🌦️' },
    53: { label: 'Drizzle',         emoji: '🌦️' },
    55: { label: 'Heavy drizzle',   emoji: '🌦️' },
    56: { label: 'Freezing drizzle',emoji: '🌧️' },
    57: { label: 'Heavy freezing drizzle', emoji: '🌧️' },
    61: { label: 'Light rain',      emoji: '🌧️' },
    63: { label: 'Rain',            emoji: '🌧️' },
    65: { label: 'Heavy rain',      emoji: '🌧️' },
    66: { label: 'Freezing rain',   emoji: '🌧️' },
    67: { label: 'Heavy freezing rain', emoji: '🌧️' },
    71: { label: 'Light snow',      emoji: '🌨️' },
    73: { label: 'Snow',            emoji: '❄️' },
    75: { label: 'Heavy snow',      emoji: '❄️' },
    77: { label: 'Snow grains',     emoji: '🌨️' },
    80: { label: 'Light showers',   emoji: '🌦️' },
    81: { label: 'Showers',         emoji: '🌧️' },
    82: { label: 'Violent showers', emoji: '⛈️' },
    85: { label: 'Snow showers',    emoji: '🌨️' },
    86: { label: 'Heavy snow showers', emoji: '🌨️' },
    95: { label: 'Thunderstorm',    emoji: '⛈️' },
    96: { label: 'Thunderstorm + hail', emoji: '⛈️' },
    99: { label: 'Thunderstorm + heavy hail', emoji: '⛈️' },
  };
  function wmo(code) {
    return WMO[code] || { label: 'Unknown', emoji: '🌡️' };
  }

  const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

  // Persist city selection
  let cityName = ctx.state.city || 'London';
  let useF = ctx.state.useF ?? false;

  // --- Styles ---
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .weather-root {
      font-family: system-ui, sans-serif;
      color: ${colors.text};
      background: ${colors.background};
      height: 100%;
      display: flex;
      flex-direction: column;
      padding: 14px 16px 10px;
      gap: 10px;
      overflow: hidden;
    }
    .top-bar {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .city-input {
      flex: 1;
      background: ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
      border-radius: 8px;
      color: ${colors.text};
      font-size: 14px;
      padding: 6px 10px;
      outline: none;
    }
    .city-input:focus { border-color: ${colors.accent}; }
    .search-btn, .unit-btn {
      background: ${colors.accent};
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    .unit-btn {
      background: ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.08)'};
      color: ${colors.text};
    }
    .unit-btn:hover, .search-btn:hover { opacity: 0.85; }
    .now-card {
      background: ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)'};
      border-radius: 14px;
      padding: 14px 16px;
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .now-icon { font-size: 52px; line-height: 1; }
    .now-info { flex: 1; }
    .now-temp { font-size: 42px; font-weight: 700; line-height: 1; }
    .now-label { font-size: 15px; opacity: 0.7; margin-top: 2px; }
    .now-city { font-size: 17px; font-weight: 600; margin-bottom: 2px; }
    .now-meta {
      display: flex;
      gap: 16px;
      flex-wrap: wrap;
      margin-top: 8px;
    }
    .now-meta-item {
      font-size: 13px;
      opacity: 0.75;
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .section-label {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      opacity: 0.45;
      margin-bottom: 4px;
    }
    .daily-row {
      display: flex;
      gap: 6px;
      overflow-x: auto;
      padding-bottom: 4px;
      flex: 1;
    }
    .daily-row::-webkit-scrollbar { height: 3px; }
    .daily-row::-webkit-scrollbar-thumb { background: ${colors.accent}55; border-radius: 4px; }
    .day-card {
      flex: 1;
      min-width: 64px;
      background: ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)'};
      border-radius: 12px;
      padding: 10px 6px 8px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 5px;
      cursor: default;
    }
    .day-card.today {
      background: ${colors.accent}22;
      border: 1.5px solid ${colors.accent}55;
    }
    .day-name { font-size: 12px; font-weight: 700; opacity: 0.6; }
    .day-icon { font-size: 22px; line-height: 1; }
    .day-hi { font-size: 14px; font-weight: 700; }
    .day-lo { font-size: 12px; opacity: 0.55; }
    .error-msg {
      color: ${colors.down || '#e55'};
      font-size: 14px;
      text-align: center;
      padding: 20px;
      opacity: 0.9;
    }
    .loading-msg {
      font-size: 14px;
      text-align: center;
      padding: 20px;
      opacity: 0.5;
    }
    .feels-like { font-size: 12px; opacity: 0.55; margin-top: 1px; }
  `;
  document.head.appendChild(style);

  // --- DOM ---
  const root = document.createElement('div');
  root.className = 'weather-root';
  ctx.mount.appendChild(root);

  // Top bar
  const topBar = document.createElement('div');
  topBar.className = 'top-bar';

  const input = document.createElement('input');
  input.className = 'city-input';
  input.placeholder = 'Enter city…';
  input.value = cityName;

  const searchBtn = document.createElement('button');
  searchBtn.className = 'search-btn';
  searchBtn.textContent = 'Search';

  const unitBtn = document.createElement('button');
  unitBtn.className = 'unit-btn';
  unitBtn.textContent = useF ? '°C' : '°F';

  topBar.appendChild(input);
  topBar.appendChild(searchBtn);
  topBar.appendChild(unitBtn);
  root.appendChild(topBar);

  // Content area
  const content = document.createElement('div');
  content.style.cssText = 'flex:1; display:flex; flex-direction:column; gap:10px; overflow:hidden; min-height:0;';
  root.appendChild(content);

  function showLoading(msg = 'Loading weather…') {
    content.innerHTML = `<div class="loading-msg">${msg}</div>`;
  }

  function showError(msg) {
    content.innerHTML = `<div class="error-msg">⚠️ ${msg}</div>`;
  }

  function tempDisplay(c) {
    if (useF) return `${Math.round(c * 9/5 + 32)}°F`;
    return `${Math.round(c)}°C`;
  }

  // Approximate "feels like" using humidex/wind chill heuristic
  function feelsLike(tempC, humidity, windKmh) {
    // Simple approximation
    if (tempC >= 27) {
      // Heat index simplified
      const hi = -8.784695 + 1.61139411*tempC + 2.3388810*humidity
        - 0.14611605*tempC*humidity - 0.012308094*(tempC**2)
        - 0.016424828*(humidity**2) + 0.002211732*(tempC**2)*humidity
        + 0.00072546*(tempC)*(humidity**2) - 0.000003582*(tempC**2)*(humidity**2);
      return hi;
    }
    if (tempC <= 10 && windKmh > 4.8) {
      // Wind chill
      const wc = 13.12 + 0.6215*tempC - 11.37*(windKmh**0.16) + 0.3965*tempC*(windKmh**0.16);
      return wc;
    }
    return tempC;
  }

  async function loadWeather() {
    const city = input.value.trim();
    if (!city) return;
    showLoading(`Fetching weather for "${city}"…`);

    // 1. Geocode
    const geoRes = await ctx.data.http({
      url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en`,
      cacheSeconds: 300
    });

    if (geoRes.status !== 200) {
      showError(`Geocoding failed (${geoRes.status})`);
      return;
    }
    const hit = geoRes.data?.results?.[0];
    if (!hit) {
      showError(`City "${city}" not found. Try another name.`);
      return;
    }

    const { latitude, longitude, name, country, admin1 } = hit;
    const displayName = [name, admin1, country].filter(Boolean).join(', ');

    // 2. Forecast
    const wRes = await ctx.data.http({
      url: `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
           `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m` +
           `&daily=temperature_2m_max,temperature_2m_min,weather_code` +
           `&timezone=auto&forecast_days=7`,
      cacheSeconds: 300
    });

    if (wRes.status !== 200) {
      showError(`Weather API error (${wRes.status})`);
      return;
    }

    if (wRes.data?.error) {
      showError(wRes.data.reason || 'Weather API error');
      return;
    }

    const w = wRes.data;
    const cur = w.current;
    const daily = w.daily;

    const tempC = cur.temperature_2m;
    const apparentC = cur.apparent_temperature;
    const humidity = cur.relative_humidity_2m;
    const wind = cur.wind_speed_10m;
    const code = cur.weather_code;
    const { label, emoji } = wmo(code);

    // Build current card
    content.innerHTML = '';

    // Now card
    const nowCard = document.createElement('div');
    nowCard.className = 'now-card';

    nowCard.innerHTML = `
      <div class="now-icon">${emoji}</div>
      <div class="now-info">
        <div class="now-city">${displayName}</div>
        <div class="now-temp">${tempDisplay(tempC)}</div>
        <div class="now-label">${label}</div>
        <div class="feels-like">Feels like ${tempDisplay(apparentC)}</div>
        <div class="now-meta">
          <span class="now-meta-item">💧 ${humidity}%</span>
          <span class="now-meta-item">💨 ${Math.round(wind)} km/h</span>
        </div>
      </div>
    `;
    content.appendChild(nowCard);

    // 7-day forecast
    const forecastWrap = document.createElement('div');
    const sectionLabel = document.createElement('div');
    sectionLabel.className = 'section-label';
    sectionLabel.textContent = '7-Day Forecast';
    forecastWrap.appendChild(sectionLabel);

    const dailyRow = document.createElement('div');
    dailyRow.className = 'daily-row';

    const todayStr = (w.current?.time || '').slice(0, 10);

    for (let i = 0; i < daily.time.length; i++) {
      const dateStr = daily.time[i];
      const dateObj = new Date(dateStr + 'T12:00:00');
      const dayLabel = i === 0 ? 'Today' : DAY_NAMES[dateObj.getDay()];
      const hi = daily.temperature_2m_max[i];
      const lo = daily.temperature_2m_min[i];
      const dc = daily.weather_code[i];
      const { emoji: de } = wmo(dc);

      const card = document.createElement('div');
      card.className = 'day-card' + (i === 0 ? ' today' : '');
      card.innerHTML = `
        <div class="day-name">${dayLabel}</div>
        <div class="day-icon">${de}</div>
        <div class="day-hi">${tempDisplay(hi)}</div>
        <div class="day-lo">${tempDisplay(lo)}</div>
      `;
      dailyRow.appendChild(card);
    }

    forecastWrap.appendChild(dailyRow);
    content.appendChild(forecastWrap);

    // Save state
    cityName = city;
    ctx.setState({ city: cityName, useF });
  }

  // Event handlers
  searchBtn.addEventListener('click', loadWeather);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') loadWeather(); });

  unitBtn.addEventListener('click', () => {
    useF = !useF;
    unitBtn.textContent = useF ? '°C' : '°F';
    ctx.setState({ city: cityName, useF });
    loadWeather();
  });

  // Initial load
  showLoading();
  await loadWeather();

  ctx.onCleanup(() => {
    style.remove();
  });
}
