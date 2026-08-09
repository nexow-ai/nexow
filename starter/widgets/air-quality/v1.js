export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const el = ctx.mount;

  el.innerHTML = `
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      .aq-root {
        font-family: system-ui, sans-serif;
        background: ${colors.background};
        color: ${colors.text};
        height: 100%;
        width: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: 16px;
        gap: 12px;
        overflow: auto;
      }
      .aq-loading {
        font-size: 14px;
        opacity: 0.6;
        text-align: center;
      }
      .aq-location {
        font-size: 13px;
        opacity: 0.55;
        text-align: center;
        letter-spacing: 0.04em;
      }
      .aq-index-wrap {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
      }
      .aq-number {
        font-size: clamp(56px, 14vw, 100px);
        font-weight: 800;
        line-height: 1;
        letter-spacing: -2px;
      }
      .aq-label {
        font-size: clamp(16px, 4vw, 24px);
        font-weight: 700;
        letter-spacing: 0.02em;
      }
      .aq-desc {
        font-size: 13px;
        opacity: 0.75;
        text-align: center;
        max-width: 340px;
        line-height: 1.5;
      }
      .aq-bar {
        width: min(320px, 90%);
        height: 10px;
        border-radius: 5px;
        background: linear-gradient(to right, #50c878, #a8e063, #ffe066, #ffaa33, #e05555, #9b1b30);
        position: relative;
      }
      .aq-bar-marker {
        position: absolute;
        top: -4px;
        width: 18px;
        height: 18px;
        border-radius: 50%;
        border: 3px solid ${colors.background};
        transform: translateX(-50%);
        transition: left 0.6s ease;
        box-shadow: 0 1px 4px rgba(0,0,0,0.3);
      }
      .aq-pollutants {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
        gap: 8px;
        width: min(380px, 100%);
      }
      .aq-pill {
        border-radius: 10px;
        padding: 10px 8px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
        background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)'};
      }
      .aq-pill-name {
        font-size: 11px;
        opacity: 0.55;
        font-weight: 600;
        letter-spacing: 0.05em;
        text-transform: uppercase;
      }
      .aq-pill-value {
        font-size: 18px;
        font-weight: 700;
        line-height: 1;
      }
      .aq-pill-unit {
        font-size: 10px;
        opacity: 0.5;
      }
      .aq-updated {
        font-size: 11px;
        opacity: 0.4;
        text-align: center;
      }
      .aq-error {
        font-size: 13px;
        color: #e05555;
        text-align: center;
        max-width: 320px;
      }
    </style>
    <div class="aq-root">
      <div class="aq-loading">📍 Detecting your location…</div>
    </div>
  `;

  const root = el.querySelector('.aq-root');

  // AQI colour scale (EAQI: 0-20 Good, 20-40 Fair, 40-60 Moderate, 60-80 Poor, 80-100 Very Poor, 100+ Extremely Poor)
  function aqiInfo(aqi) {
    if (aqi <= 20) return { label: 'Good', color: '#50c878', desc: 'Air quality is excellent. Enjoy outdoor activities freely.' };
    if (aqi <= 40) return { label: 'Fair', color: '#a8e063', desc: 'Air quality is acceptable. Unusually sensitive people should consider limiting prolonged outdoor exertion.' };
    if (aqi <= 60) return { label: 'Moderate', color: '#ffe066', desc: 'Members of sensitive groups may experience health effects. The general public is not likely to be affected.' };
    if (aqi <= 80) return { label: 'Poor', color: '#ffaa33', desc: 'Everyone may begin to experience health effects. Sensitive groups should limit prolonged outdoor exertion.' };
    if (aqi <= 100) return { label: 'Very Poor', color: '#e05555', desc: 'Health warnings of emergency conditions. Everyone is more likely to be affected; avoid outdoor exertion.' };
    return { label: 'Extremely Poor', color: '#9b1b30', desc: 'Health alert: everyone may experience serious health effects. Remain indoors and keep windows closed.' };
  }

  function markerPct(aqi) {
    return Math.min(98, Math.max(2, (Math.min(aqi, 150) / 150) * 100));
  }

  function render(data, locationName) {
    const { current, current_units } = data;
    const aqi = current.european_aqi;
    const info = aqiInfo(aqi);
    const pct = markerPct(aqi);

    const pollutants = [
      { key: 'pm2_5',          label: 'PM2.5' },
      { key: 'pm10',           label: 'PM10' },
      { key: 'ozone',          label: 'O₃' },
      { key: 'nitrogen_dioxide', label: 'NO₂' },
      { key: 'sulphur_dioxide',  label: 'SO₂' },
      { key: 'carbon_monoxide',  label: 'CO' },
    ];

    root.innerHTML = `
      <div class="aq-location">📍 ${locationName}</div>

      <div class="aq-index-wrap">
        <div class="aq-number" style="color:${info.color}">${aqi}</div>
        <div class="aq-label" style="color:${info.color}">${info.label}</div>
      </div>

      <div class="aq-bar">
        <div class="aq-bar-marker" style="left:${pct}%;background:${info.color}"></div>
      </div>

      <div class="aq-desc">${info.desc}</div>

      <div class="aq-pollutants">
        ${pollutants.map(p => {
          const val = current[p.key];
          const unit = current_units[p.key] || '';
          if (val == null) return '';
          const displayVal = val >= 100 ? Math.round(val) : val.toFixed(1);
          return `
            <div class="aq-pill">
              <div class="aq-pill-name">${p.label}</div>
              <div class="aq-pill-value">${displayVal}</div>
              <div class="aq-pill-unit">${unit}</div>
            </div>`;
        }).join('')}
      </div>

      <div class="aq-updated">European AQI · updated ${current.time.replace('T', ' ')}</div>
    `;
  }

  function showError(msg) {
    root.innerHTML = `<div class="aq-error">⚠️ ${msg}</div>`;
  }

  // Get geolocation
  try {
    const coords = await new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('Geolocation not available in this browser.'));
      navigator.geolocation.getCurrentPosition(
        p => resolve(p.coords),
        e => reject(new Error('Location access denied. Please allow location access and reload.')),
        { timeout: 10000 }
      );
    });

    const { latitude, longitude } = coords;

    // Reverse geocode using open-meteo geocoding (we'll use a simple approach)
    root.querySelector('.aq-loading').textContent = '🌍 Fetching air quality…';

    // Fetch air quality
    const aqUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${latitude.toFixed(4)}&longitude=${longitude.toFixed(4)}&current=european_aqi,pm2_5,pm10,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone&timezone=auto`;
    const aqRes = await ctx.data.http({ url: aqUrl, cacheSeconds: 300 });

    if (aqRes.status !== 200) {
      showError(aqRes.data?.reason || `API error ${aqRes.status}`);
      return;
    }

    if (aqRes.data?.error) {
      showError(aqRes.data.reason || 'Air quality API error');
      return;
    }

    // Get a location name via reverse geocode
    let locationName = `${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°`;
    try {
      const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${latitude.toFixed(2)},${longitude.toFixed(2)}&count=1&language=en`;
      // Use a broader reverse geocode via nominatim-style from open-meteo's data
      // Fall back to coordinates — open-meteo geocoding is forward only
      // Use the timezone as a proxy for location name
      const tz = aqRes.data?.timezone || '';
      if (tz) {
        const parts = tz.split('/');
        locationName = parts[parts.length - 1].replace(/_/g, ' ');
      }
    } catch (_) {}

    render(aqRes.data, locationName);

    // Refresh every 10 minutes
    const timer = setInterval(async () => {
      try {
        const r = await ctx.data.http({ url: aqUrl, cacheSeconds: 300 });
        if (r.status === 200 && !r.data?.error) render(r.data, locationName);
      } catch (_) {}
    }, 10 * 60 * 1000);
    ctx.onCleanup(() => clearInterval(timer));

  } catch (err) {
    showError(err.message || 'Could not retrieve location.');
  }
}
