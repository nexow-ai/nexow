export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── WMO weather code → emoji + label ──────────────────────────────────────
  function wmoInfo(code) {
    if (code === 0)              return { icon: '☀️',  label: 'Clear' };
    if (code === 1)              return { icon: '🌤️', label: 'Mostly clear' };
    if (code === 2)              return { icon: '⛅',  label: 'Partly cloudy' };
    if (code === 3)              return { icon: '☁️',  label: 'Overcast' };
    if (code <= 48)              return { icon: '🌫️', label: 'Fog' };
    if (code <= 57)              return { icon: '🌦️', label: 'Drizzle' };
    if (code <= 67)              return { icon: '🌧️', label: 'Rain' };
    if (code <= 77)              return { icon: '❄️',  label: 'Snow' };
    if (code <= 82)              return { icon: '🌦️', label: 'Showers' };
    if (code <= 86)              return { icon: '🌨️', label: 'Snow showers' };
    if (code <= 99)              return { icon: '⛈️',  label: 'Thunderstorm' };
    return { icon: '🌡️', label: 'Unknown' };
  }

  const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

  // ── Persisted state ────────────────────────────────────────────────────────
  let { cityName, lat, lon, useFahrenheit } = ctx.state;
  cityName     = cityName     || 'New York';
  lat          = lat          != null ? lat : 40.7128;
  lon          = lon          != null ? lon : -74.006;
  useFahrenheit = useFahrenheit ?? false;

  // ── Root styles ────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    height: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  `;

  ctx.mount.innerHTML = `
    <style>
      .ww-root * { box-sizing: border-box; }
      .ww-search-row {
        display: flex; gap: 6px; padding: 10px 12px 6px;
        align-items: center; flex-shrink: 0;
      }
      .ww-input {
        flex: 1; padding: 7px 10px; border-radius: 8px;
        border: 1px solid ${dark ? '#444' : '#ccc'};
        background: ${dark ? '#1e1e1e' : '#f5f5f5'};
        color: ${colors.text}; font-size: 14px; outline: none;
      }
      .ww-input:focus { border-color: ${colors.accent}; }
      .ww-btn {
        padding: 7px 13px; border-radius: 8px; border: none; cursor: pointer;
        background: ${colors.accent}; color: #fff; font-size: 14px; font-weight: 600;
        flex-shrink: 0;
      }
      .ww-btn:hover { opacity: .85; }
      .ww-unit-btn {
        padding: 7px 10px; border-radius: 8px; border: 1px solid ${dark ? '#444' : '#ccc'};
        background: ${dark ? '#222' : '#eee'}; color: ${colors.text};
        font-size: 13px; cursor: pointer; flex-shrink: 0;
      }
      .ww-unit-btn:hover { opacity: .8; }

      /* Dropdown */
      .ww-dropdown {
        position: absolute; left: 12px; right: 12px;
        background: ${dark ? '#1e1e1e' : '#fff'};
        border: 1px solid ${dark ? '#444' : '#ddd'};
        border-radius: 8px; overflow: hidden;
        z-index: 99; box-shadow: 0 4px 16px rgba(0,0,0,.25);
        max-height: 210px; overflow-y: auto;
      }
      .ww-dd-item {
        padding: 9px 12px; cursor: pointer; font-size: 14px;
        border-bottom: 1px solid ${dark ? '#333' : '#f0f0f0'};
        transition: background .1s;
      }
      .ww-dd-item:last-child { border-bottom: none; }
      .ww-dd-item:hover { background: ${dark ? '#2a2a2a' : '#f5f5f5'}; }
      .ww-dd-empty { padding: 12px; font-size: 14px; color: ${dark ? '#888' : '#777'}; }

      .ww-error { padding: 12px 16px; color: #e55; font-size: 14px; }
      .ww-loading { padding: 20px 16px; color: ${dark ? '#888' : '#777'}; font-size: 14px; }

      .ww-city-label {
        padding: 2px 12px 4px; font-size: 18px; font-weight: 700; flex-shrink: 0;
      }
      .ww-city-sub {
        font-size: 12px; color: ${dark ? '#888' : '#888'}; font-weight: 400;
      }

      /* Current conditions */
      .ww-current {
        display: flex; align-items: center; gap: 10px;
        padding: 8px 14px 10px; flex-shrink: 0;
      }
      .ww-current-icon { font-size: 52px; line-height: 1; }
      .ww-current-temp { font-size: 48px; font-weight: 800; letter-spacing: -2px; }
      .ww-current-meta { display: flex; flex-direction: column; gap: 2px; }
      .ww-current-label { font-size: 15px; color: ${dark ? '#aaa' : '#555'}; }
      .ww-current-details {
        display: flex; gap: 16px; padding: 0 14px 10px; flex-wrap: wrap; flex-shrink: 0;
      }
      .ww-detail {
        display: flex; flex-direction: column; gap: 1px;
      }
      .ww-detail-label { font-size: 11px; color: ${dark ? '#777' : '#999'}; text-transform: uppercase; letter-spacing: .04em; }
      .ww-detail-val { font-size: 16px; font-weight: 600; }

      /* Divider */
      .ww-divider { border: none; border-top: 1px solid ${dark ? '#333' : '#eee'}; margin: 0 12px 8px; flex-shrink: 0; }

      /* 7-day row */
      .ww-days {
        display: flex; gap: 0; overflow-x: auto; padding: 0 8px 10px;
        flex-shrink: 0; scrollbar-width: none;
      }
      .ww-days::-webkit-scrollbar { display: none; }
      .ww-day-card {
        flex: 1; min-width: 62px;
        display: flex; flex-direction: column; align-items: center;
        padding: 8px 4px; border-radius: 10px; gap: 3px;
      }
      .ww-day-card.today { background: ${dark ? '#1f2d1f' : '#edf7ed'}; }
      .ww-day-name { font-size: 12px; font-weight: 700; color: ${dark ? '#aaa' : '#666'}; }
      .ww-day-icon { font-size: 26px; line-height: 1.2; }
      .ww-day-hi { font-size: 15px; font-weight: 700; }
      .ww-day-lo { font-size: 13px; color: ${dark ? '#777' : '#999'}; }
    </style>

    <div style="position:relative; flex-shrink:0;">
      <div class="ww-search-row">
        <input class="ww-input" id="ww-input" type="text" placeholder="Search city…" autocomplete="off" />
        <button class="ww-btn" id="ww-search-btn">Search</button>
        <button class="ww-unit-btn" id="ww-unit-btn">°F / °C</button>
      </div>
      <div id="ww-dropdown" style="display:none;" class="ww-dropdown"></div>
    </div>

    <div id="ww-body" style="flex:1; overflow:hidden; display:flex; flex-direction:column;">
      <div class="ww-loading">Loading weather…</div>
    </div>
  `;

  const input      = ctx.mount.querySelector('#ww-input');
  const searchBtn  = ctx.mount.querySelector('#ww-search-btn');
  const unitBtn    = ctx.mount.querySelector('#ww-unit-btn');
  const dropdown   = ctx.mount.querySelector('#ww-dropdown');
  const body       = ctx.mount.querySelector('#ww-body');

  input.value = cityName;

  // ── Render weather into #ww-body ───────────────────────────────────────────
  async function loadWeather() {
    body.innerHTML = '<div class="ww-loading">Loading weather…</div>';
    const tempUnit = useFahrenheit ? 'fahrenheit' : 'celsius';
    const windUnit = useFahrenheit ? 'mph' : 'kmh';
    const url = `https://api.open-meteo.com/v1/forecast`
      + `?latitude=${lat}&longitude=${lon}`
      + `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m`
      + `&daily=temperature_2m_max,temperature_2m_min,weather_code`
      + `&temperature_unit=${tempUnit}&wind_speed_unit=${windUnit}`
      + `&timezone=auto&forecast_days=7`;

    const res = await ctx.data.http({ url, cacheSeconds: 300 });
    if (res.status !== 200 || !res.data) {
      body.innerHTML = `<div class="ww-error">⚠ Weather fetch failed (HTTP ${res.status}).</div>`;
      return;
    }
    const d = res.data;
    if (d.error) {
      body.innerHTML = `<div class="ww-error">⚠ ${d.reason}</div>`;
      return;
    }

    const c    = d.current;
    const cu   = d.current_units;
    const days = d.daily;
    const info = wmoInfo(c.weather_code);
    const deg  = useFahrenheit ? '°F' : '°C';
    const spd  = useFahrenheit ? 'mph' : 'km/h';

    const todayIdx = new Date(days.time[0]).getDay();
    let daysHTML = '';
    for (let i = 0; i < days.time.length; i++) {
      const dayDate  = new Date(days.time[i] + 'T12:00:00');
      const dayName  = i === 0 ? 'Today' : DAY_NAMES[dayDate.getDay()];
      const di       = wmoInfo(days.weather_code[i]);
      const hi       = Math.round(days.temperature_2m_max[i]);
      const lo       = Math.round(days.temperature_2m_min[i]);
      daysHTML += `
        <div class="ww-day-card ${i === 0 ? 'today' : ''}">
          <div class="ww-day-name">${dayName}</div>
          <div class="ww-day-icon">${di.icon}</div>
          <div class="ww-day-hi">${hi}${deg}</div>
          <div class="ww-day-lo">${lo}${deg}</div>
        </div>`;
    }

    body.innerHTML = `
      <div class="ww-city-label">
        ${cityName} <span class="ww-city-sub">${d.timezone?.replace('_', ' ')}</span>
      </div>
      <div class="ww-current">
        <div class="ww-current-icon">${info.icon}</div>
        <div class="ww-current-temp">${Math.round(c.temperature_2m)}${deg}</div>
        <div class="ww-current-meta">
          <div style="font-size:15px;font-weight:600;">${info.label}</div>
          <div class="ww-current-label">Feels like ${Math.round(c.apparent_temperature)}${deg}</div>
        </div>
      </div>
      <div class="ww-current-details">
        <div class="ww-detail">
          <div class="ww-detail-label">Humidity</div>
          <div class="ww-detail-val">${c.relative_humidity_2m}%</div>
        </div>
        <div class="ww-detail">
          <div class="ww-detail-label">Wind</div>
          <div class="ww-detail-val">${Math.round(c.wind_speed_10m)} ${spd}</div>
        </div>
      </div>
      <hr class="ww-divider" />
      <div class="ww-days">${daysHTML}</div>
    `;
  }

  // ── Geocode search → dropdown ──────────────────────────────────────────────
  let searchResults = [];

  function showDropdown(items) {
    if (!items.length) {
      dropdown.style.display = 'block';
      dropdown.innerHTML = `<div class="ww-dd-empty">No cities found for "${input.value.trim()}" — try a different spelling.</div>`;
      return;
    }
    dropdown.style.display = 'block';
    dropdown.innerHTML = items.map((r, i) => {
      const sub = [r.admin1, r.country].filter(Boolean).join(', ');
      return `<div class="ww-dd-item" data-idx="${i}">
        <strong>${r.name}</strong> <span style="font-size:12px;color:${dark?'#888':'#999'}">${sub}</span>
      </div>`;
    }).join('');
  }

  function hideDropdown() {
    dropdown.style.display = 'none';
    dropdown.innerHTML = '';
    searchResults = [];
  }

  async function doSearch() {
    const q = input.value.trim();
    if (!q) return;
    dropdown.style.display = 'block';
    dropdown.innerHTML = `<div class="ww-dd-empty">Searching…</div>`;

    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=en`;
    const res = await ctx.data.http({ url: geoUrl, cacheSeconds: 300 });
    if (res.status !== 200 || !res.data) {
      dropdown.style.display = 'block';
      dropdown.innerHTML = `<div class="ww-dd-empty">Search failed (HTTP ${res.status}).</div>`;
      return;
    }
    searchResults = res.data.results || [];
    showDropdown(searchResults);
  }

  function selectResult(r) {
    cityName     = r.name + (r.admin1 ? `, ${r.admin1}` : '') + (r.country ? `, ${r.country}` : '');
    lat          = r.latitude;
    lon          = r.longitude;
    input.value  = cityName;
    ctx.setState({ cityName, lat, lon, useFahrenheit });
    hideDropdown();
    loadWeather();
  }

  // ── Event wiring ───────────────────────────────────────────────────────────
  searchBtn.addEventListener('click', doSearch);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') doSearch();
    if (e.key === 'Escape') hideDropdown();
  });

  dropdown.addEventListener('click', e => {
    const item = e.target.closest('.ww-dd-item');
    if (!item) return;
    const idx = parseInt(item.dataset.idx, 10);
    if (searchResults[idx]) selectResult(searchResults[idx]);
  });

  unitBtn.addEventListener('click', () => {
    useFahrenheit = !useFahrenheit;
    ctx.setState({ cityName, lat, lon, useFahrenheit });
    loadWeather();
  });

  // Close dropdown when clicking outside
  document.addEventListener('click', e => {
    if (!ctx.mount.contains(e.target)) hideDropdown();
  });

  // ── Initial load ───────────────────────────────────────────────────────────
  loadWeather();
}
