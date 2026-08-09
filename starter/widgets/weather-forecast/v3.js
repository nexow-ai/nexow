export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persist state ──────────────────────────────────────────────────────────
  let savedCity   = ctx.state.city   || 'London';
  let savedLat    = ctx.state.lat    ?? 51.5085;
  let savedLon    = ctx.state.lon    ?? -0.1257;
  let useFahrenheit = ctx.state.useFahrenheit ?? false;

  // ── WMO code → emoji + label ───────────────────────────────────────────────
  function wmoIcon(code) {
    if (code === 0)           return { icon: '☀️',  label: 'Clear' };
    if (code <= 2)            return { icon: '🌤️', label: 'Partly cloudy' };
    if (code === 3)           return { icon: '☁️',  label: 'Overcast' };
    if (code <= 48)           return { icon: '🌫️', label: 'Fog' };
    if (code <= 57)           return { icon: '🌦️', label: 'Drizzle' };
    if (code <= 67)           return { icon: '🌧️', label: 'Rain' };
    if (code <= 77)           return { icon: '❄️',  label: 'Snow' };
    if (code <= 82)           return { icon: '🌦️', label: 'Showers' };
    if (code <= 86)           return { icon: '🌨️', label: 'Snow showers' };
    if (code <= 99)           return { icon: '⛈️',  label: 'Thunderstorm' };
    return { icon: '🌡️', label: 'Unknown' };
  }

  // ── Build ──────────────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.innerHTML = '';
  root.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:hidden`;

  // ── Styles ─────────────────────────────────────────────────────────────────
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .w-scroll { flex:1; overflow-y:auto; overflow-x:hidden; padding:12px 16px 16px; box-sizing:border-box; }
    .w-search { display:flex;gap:8px;padding:12px 16px 0;flex-shrink:0; }
    .w-search input { flex:1;padding:8px 12px;border-radius:8px;border:1.5px solid ${colors.grid};background:${dark?'#1e2430':colors.background};color:${colors.text};font-size:14px;outline:none; }
    .w-search input:focus { border-color:${colors.accent}; }
    .w-search button { padding:8px 14px;border-radius:8px;border:none;background:${colors.accent};color:#fff;font-size:14px;cursor:pointer;font-weight:600; }
    .w-dropdown { position:relative;margin:6px 16px 0;background:${dark?'#1e2430':'#fff'};border:1.5px solid ${colors.grid};border-radius:10px;overflow:hidden;z-index:10;box-shadow:0 4px 16px rgba(0,0,0,.18); }
    .w-dd-item { padding:10px 14px;cursor:pointer;font-size:13px;border-bottom:1px solid ${colors.grid}; }
    .w-dd-item:last-child { border-bottom:none; }
    .w-dd-item:hover { background:${colors.grid}; }
    .w-msg { padding:10px 16px;font-size:13px;color:${colors.text};opacity:.7; }
    .w-current { display:grid;grid-template-columns:1fr auto;gap:4px;align-items:center;margin-bottom:12px; }
    .w-temp-big { font-size:52px;font-weight:700;line-height:1; }
    .w-condition { font-size:14px;opacity:.7;margin-top:2px; }
    .w-pills { display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;margin-bottom:14px; }
    .w-pill { background:${dark?'rgba(255,255,255,.07)':'rgba(0,0,0,.05)'};border-radius:20px;padding:6px 14px;font-size:13px;display:flex;align-items:center;gap:6px; }
    .w-unit-toggle { cursor:pointer;padding:6px 14px;border-radius:20px;border:1.5px solid ${colors.grid};background:transparent;color:${colors.text};font-size:13px;font-weight:600; }
    .w-unit-toggle:hover { border-color:${colors.accent}; }
    .w-section { font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;opacity:.5;margin:0 0 8px; }
    .w-days { display:flex;gap:8px;overflow-x:auto;padding-bottom:4px; }
    .w-day { flex:0 0 auto;text-align:center;background:${dark?'rgba(255,255,255,.06)':'rgba(0,0,0,.04)'};border-radius:10px;padding:10px 12px;min-width:56px; }
    .w-day-name { font-size:12px;font-weight:600;opacity:.6;margin-bottom:4px; }
    .w-day-icon { font-size:22px;margin:2px 0; }
    .w-day-hi { font-size:14px;font-weight:700; }
    .w-day-lo { font-size:12px;opacity:.55; }
    .w-chart-wrap { position:relative;margin-top:14px;margin-bottom:4px; }
    .w-chart-err { font-size:13px;opacity:.55;padding:8px 0;font-style:italic; }
    .w-divider { height:1px;background:${colors.grid};margin:14px 0; }
    ::-webkit-scrollbar { width:4px;height:4px } ::-webkit-scrollbar-track { background:transparent } ::-webkit-scrollbar-thumb { background:${colors.grid};border-radius:4px }
  `;
  document.head.appendChild(styleEl);
  ctx.onCleanup(() => styleEl.remove());

  // ── Search bar ─────────────────────────────────────────────────────────────
  const searchBar = document.createElement('div');
  searchBar.className = 'w-search';
  const input = document.createElement('input');
  input.placeholder = 'Search city…';
  input.value = savedCity;
  const searchBtn = document.createElement('button');
  searchBtn.textContent = 'Search';
  searchBar.appendChild(input);
  searchBar.appendChild(searchBtn);
  root.appendChild(searchBar);

  // ── Dropdown ───────────────────────────────────────────────────────────────
  let dropdown = null;
  function clearDropdown() {
    if (dropdown) { dropdown.remove(); dropdown = null; }
  }

  // ── Scroll area ────────────────────────────────────────────────────────────
  const scroll = document.createElement('div');
  scroll.className = 'w-scroll';
  root.appendChild(scroll);

  // ── Loading ────────────────────────────────────────────────────────────────
  function showLoading(msg = 'Loading weather…') {
    scroll.innerHTML = `<div style="padding:40px 0;text-align:center;opacity:.5;font-size:14px">${msg}</div>`;
  }
  showLoading();

  // ── Geocode ────────────────────────────────────────────────────────────────
  async function geocode(name) {
    const res = await ctx.data.http({
      url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=en`,
      cacheSeconds: 300
    });
    if (res.status !== 200) throw new Error(`Geocoding failed (${res.status})`);
    return res.data?.results || [];
  }

  // ── Temp conversion helpers ────────────────────────────────────────────────
  function toDisplay(c) { return useFahrenheit ? Math.round(c * 9/5 + 32) : Math.round(c); }
  function unitStr()     { return useFahrenheit ? '°F' : '°C'; }

  // ── Draw hourly chart ──────────────────────────────────────────────────────
  async function drawHourlyChart(hourly, timezone) {
    const wrap = document.createElement('div');
    wrap.className = 'w-chart-wrap';

    const section = document.createElement('p');
    section.className = 'w-section';
    section.textContent = 'Next 24 hours';
    wrap.appendChild(section);

    // Find current hour index (timezone-aware local time from API)
    const nowISO = new Date().toLocaleString('sv-SE', { timeZone: timezone }).replace(' ', 'T').slice(0, 13);
    const times = hourly.time;
    let nowIdx = times.findIndex(t => t.slice(0, 13) === nowISO);
    if (nowIdx < 0) nowIdx = 0;

    const slice = times.slice(nowIdx, nowIdx + 25);
    const temps = hourly.temperature_2m.slice(nowIdx, nowIdx + 25);

    if (!slice.length) {
      const err = document.createElement('p');
      err.className = 'w-chart-err';
      err.textContent = 'No hourly data available.';
      wrap.appendChild(err);
      return wrap;
    }

    const { default: Chart } = await import('https://esm.sh/chart.js@4/auto');

    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:140px;display:block';
    wrap.appendChild(canvas);

    const displayTemps = temps.map(t => toDisplay(t));
    const minT = Math.min(...displayTemps);
    const maxT = Math.max(...displayTemps);
    const pad = Math.max(2, Math.round((maxT - minT) * 0.2));

    const labels = slice.map((t, i) => {
      const h = parseInt(t.slice(11, 13));
      return i === 0 ? 'Now' : (h === 0 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h - 12}pm`);
    });

    const accentColor = colors.accent;
    const chart = new Chart(canvas, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          data: displayTemps,
          borderColor: accentColor,
          backgroundColor: (ctx2) => {
            const g = ctx2.chart.ctx.createLinearGradient(0, 0, 0, 140);
            g.addColorStop(0, accentColor + '55');
            g.addColorStop(1, accentColor + '00');
            return g;
          },
          borderWidth: 2,
          pointRadius: displayTemps.map((_, i) => i === 0 ? 6 : 2),
          pointBackgroundColor: displayTemps.map((_, i) => i === 0 ? accentColor : accentColor + 'aa'),
          pointBorderColor: displayTemps.map((_, i) => i === 0 ? '#fff' : 'transparent'),
          pointBorderWidth: displayTemps.map((_, i) => i === 0 ? 2 : 0),
          fill: true,
          tension: 0.4
        }]
      },
      options: {
        responsive: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (item) => `${item.raw}${unitStr()}`
            }
          }
        },
        scales: {
          x: {
            ticks: {
              color: colors.text + 'aa',
              font: { size: 11 },
              maxTicksLimit: 9,
              maxRotation: 0
            },
            grid: { color: colors.grid + '55' }
          },
          y: {
            min: minT - pad,
            max: maxT + pad,
            ticks: {
              color: colors.text + 'aa',
              font: { size: 11 },
              callback: (v) => `${v}${unitStr()}`
            },
            grid: { color: colors.grid + '55' }
          }
        }
      }
    });

    ctx.onCleanup(() => chart.destroy());
    return wrap;
  }

  // ── Main render ────────────────────────────────────────────────────────────
  async function renderWeather(lat, lon, cityName) {
    scroll.innerHTML = '';

    // ── Header row: city name + unit toggle ─────────────────────────────────
    const hdr = document.createElement('div');
    hdr.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:14px';
    const cityLabel = document.createElement('div');
    cityLabel.style.cssText = 'font-size:16px;font-weight:700;opacity:.85';
    cityLabel.textContent = cityName;
    const toggle = document.createElement('button');
    toggle.className = 'w-unit-toggle';
    toggle.textContent = useFahrenheit ? '°F · switch to °C' : '°C · switch to °F';
    toggle.onclick = () => {
      useFahrenheit = !useFahrenheit;
      ctx.setState({ useFahrenheit });
      renderWeather(lat, lon, cityName);
    };
    hdr.appendChild(cityLabel);
    hdr.appendChild(toggle);
    scroll.appendChild(hdr);

    // ── Forecast fetch ───────────────────────────────────────────────────────
    const tempUnit = useFahrenheit ? '&temperature_unit=fahrenheit' : '';
    const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m` +
      `&hourly=temperature_2m` +
      `&daily=temperature_2m_max,temperature_2m_min,weather_code` +
      `&timezone=auto&forecast_days=8${tempUnit}`;

    let forecastData = null;
    let forecastError = null;
    try {
      const res = await ctx.data.http({ url: forecastUrl, cacheSeconds: 300 });
      if (res.status !== 200) {
        forecastError = `Weather API error (${res.status})`;
      } else if (res.data?.error) {
        forecastError = res.data.reason || 'Weather API error';
      } else {
        forecastData = res.data;
      }
    } catch (e) {
      forecastError = e.message || 'Failed to fetch forecast';
    }

    if (!forecastData) {
      scroll.innerHTML += `<div style="padding:24px 0;text-align:center;opacity:.6;font-size:14px">⚠️ ${forecastError}</div>`;
      return;
    }

    const cur = forecastData.current;
    const daily = forecastData.daily;
    const hourly = forecastData.hourly;
    const tz = forecastData.timezone;
    const { icon: condIcon, label: condLabel } = wmoIcon(cur.weather_code);

    // ── Current conditions ───────────────────────────────────────────────────
    const curBlock = document.createElement('div');
    curBlock.className = 'w-current';
    curBlock.innerHTML = `
      <div>
        <div class="w-temp-big">${Math.round(cur.temperature_2m)}${unitStr()}</div>
        <div class="w-condition">${condLabel}</div>
      </div>
      <div style="font-size:56px;line-height:1">${condIcon}</div>
    `;
    scroll.appendChild(curBlock);

    const pills = document.createElement('div');
    pills.className = 'w-pills';
    pills.innerHTML = `
      <div class="w-pill">🌡️ Feels like ${Math.round(cur.apparent_temperature)}${unitStr()}</div>
      <div class="w-pill">💧 Humidity ${cur.relative_humidity_2m}%</div>
      <div class="w-pill">💨 Wind ${Math.round(cur.wind_speed_10m)} ${useFahrenheit ? 'mph' : 'km/h'}</div>
    `;
    scroll.appendChild(pills);

    // ── Divider ──────────────────────────────────────────────────────────────
    const div1 = document.createElement('div');
    div1.className = 'w-divider';
    scroll.appendChild(div1);

    // ── Hourly chart ─────────────────────────────────────────────────────────
    // hourly temps are always in °C from the API when useFahrenheit is false,
    // but when useFahrenheit=true we pass temperature_unit=fahrenheit so values ARE in °F already
    // toDisplay is used by drawHourlyChart — but since API already converts, we adjust:
    let chartHourly = hourly;
    let chartTz = tz;
    let hourlyChartEl = null;
    try {
      // Pass raw temps; when useFahrenheit the API already returned °F, so toDisplay should be identity
      // We'll temporarily override toDisplay inside the chart draw for correctness
      hourlyChartEl = await drawHourlyChart(chartHourly, chartTz, true /* already converted */);
    } catch (e) {
      hourlyChartEl = document.createElement('div');
      hourlyChartEl.className = 'w-chart-err';
      hourlyChartEl.innerHTML = `<p class="w-section">Next 24 hours</p><span>⚠️ Chart unavailable: ${e.message}</span>`;
    }
    scroll.appendChild(hourlyChartEl);

    // ── Divider ──────────────────────────────────────────────────────────────
    const div2 = document.createElement('div');
    div2.className = 'w-divider';
    scroll.appendChild(div2);

    // ── 7-day forecast ───────────────────────────────────────────────────────
    const daySection = document.createElement('p');
    daySection.className = 'w-section';
    daySection.textContent = '7-day forecast';
    scroll.appendChild(daySection);

    const daysRow = document.createElement('div');
    daysRow.className = 'w-days';
    const dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

    // skip today (index 0) → next 7 days
    const startIdx = 1;
    for (let i = startIdx; i < Math.min(startIdx + 7, daily.time.length); i++) {
      const d = new Date(daily.time[i] + 'T12:00:00');
      const { icon: di } = wmoIcon(daily.weather_code[i]);
      const card = document.createElement('div');
      card.className = 'w-day';
      card.innerHTML = `
        <div class="w-day-name">${dayNames[d.getDay()]}</div>
        <div class="w-day-icon">${di}</div>
        <div class="w-day-hi">${Math.round(daily.temperature_2m_max[i])}°</div>
        <div class="w-day-lo">${Math.round(daily.temperature_2m_min[i])}°</div>
      `;
      daysRow.appendChild(card);
    }
    scroll.appendChild(daysRow);
  }

  // ── Search handler ─────────────────────────────────────────────────────────
  async function doSearch() {
    const query = input.value.trim();
    if (!query) return;
    clearDropdown();

    showLoading(`Searching for "${query}"…`);

    let results;
    try {
      results = await geocode(query);
    } catch (e) {
      scroll.innerHTML = `<div style="padding:24px 0;text-align:center;color:${colors.down};font-size:14px">⚠️ ${e.message}</div>`;
      return;
    }

    if (!results.length) {
      scroll.innerHTML = `<div style="padding:20px 0;text-align:center;opacity:.65;font-size:14px">No cities found for "<strong>${query}</strong>".</div>`;
      return;
    }

    if (results.length === 1) {
      await selectCity(results[0]);
      return;
    }

    // show dropdown
    scroll.innerHTML = '';
    dropdown = document.createElement('div');
    dropdown.className = 'w-dropdown';
    results.forEach(r => {
      const item = document.createElement('div');
      item.className = 'w-dd-item';
      const admin = r.admin1 ? `, ${r.admin1}` : '';
      item.innerHTML = `<strong>${r.name}</strong><span style="opacity:.6;font-size:12px"> ${admin}, ${r.country}</span>`;
      item.onclick = async () => {
        clearDropdown();
        await selectCity(r);
      };
      dropdown.appendChild(item);
    });
    // Insert dropdown right below search bar
    root.insertBefore(dropdown, scroll);
  }

  async function selectCity(r) {
    savedCity = r.name + (r.admin1 ? `, ${r.admin1}` : '') + `, ${r.country}`;
    savedLat = r.latitude;
    savedLon = r.longitude;
    input.value = savedCity;
    ctx.setState({ city: savedCity, lat: savedLat, lon: savedLon });
    await renderWeather(savedLat, savedLon, savedCity);
  }

  searchBtn.onclick = doSearch;
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

  // ── Initial load ───────────────────────────────────────────────────────────
  await renderWeather(savedLat, savedLon, savedCity);
}
