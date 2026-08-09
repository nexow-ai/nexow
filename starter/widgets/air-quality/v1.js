export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Mount skeleton ---
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};height:100%;box-sizing:border-box;overflow:auto;`;

  const root = document.createElement('div');
  root.style.cssText = `min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;`;
  root.innerHTML = `<div style="opacity:.5;font-size:14px;">Locating you…</div>`;
  ctx.mount.appendChild(root);

  // AQI colour / label helpers (European AQI: 0-20 Good, 20-40 Fair, 40-60 Moderate, 60-80 Poor, 80-100 Very Poor, >100 Extremely Poor)
  function aqiMeta(v) {
    if (v <= 20) return { label: 'Good',            desc: 'Air quality is great — enjoy outdoor activities freely.',               bg: '#4caf50', fg: '#fff' };
    if (v <= 40) return { label: 'Fair',            desc: 'Acceptable quality. Unusually sensitive people may feel minor effects.', bg: '#cddc39', fg: '#333' };
    if (v <= 60) return { label: 'Moderate',        desc: 'Sensitive groups (elderly, children, asthmatics) should reduce prolonged outdoor exertion.', bg: '#ff9800', fg: '#fff' };
    if (v <= 80) return { label: 'Poor',            desc: 'Everyone may start to experience health effects. Limit outdoor activity.', bg: '#f44336', fg: '#fff' };
    if (v <= 100) return { label: 'Very Poor',      desc: 'Health warnings for everyone. Avoid prolonged outdoor exertion.',         bg: '#9c27b0', fg: '#fff' };
    return         { label: 'Extremely Poor',       desc: 'Emergency conditions. Avoid all outdoor activity.',                       bg: '#7b1fa2', fg: '#fff' };
  }

  function pollutantBar(name, value, unit, max, color) {
    const pct = Math.min(100, (value / max) * 100);
    return `
      <div style="margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;opacity:.8;">
          <span>${name}</span>
          <span style="font-weight:600;">${value !== null ? value.toFixed(1) : '—'} ${unit}</span>
        </div>
        <div style="background:${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.1)'};border-radius:4px;height:8px;overflow:hidden;">
          <div style="width:${pct}%;height:100%;background:${color};border-radius:4px;transition:width .6s;"></div>
        </div>
      </div>`;
  }

  function render_data(lat, lon, locationName) {
    const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=european_aqi,pm2_5,pm10,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone&timezone=auto`;
    ctx.data.http({ url, cacheSeconds: 300 }).then(res => {
      if (res.status !== 200 || !res.data) {
        root.innerHTML = `<div style="color:#f44336;font-size:13px;">Error fetching air quality: HTTP ${res.status}</div>`;
        return;
      }
      const c = res.data.current;
      const u = res.data.current_units;
      if (c.european_aqi === undefined || c.european_aqi === null) {
        root.innerHTML = `<div style="opacity:.6;font-size:14px;">No AQI data available for this location.</div>`;
        return;
      }

      const aqi = Math.round(c.european_aqi);
      const meta = aqiMeta(aqi);
      const now = new Date(res.data.current.time);
      const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      // AQI scale bar segments
      const segments = [
        { label:'Good', color:'#4caf50' },
        { label:'Fair', color:'#cddc39' },
        { label:'Moderate', color:'#ff9800' },
        { label:'Poor', color:'#f44336' },
        { label:'Very Poor', color:'#9c27b0' },
        { label:'Extremely Poor', color:'#7b1fa2' },
      ];
      const scalePct = Math.min(100, (aqi / 120) * 100);

      root.innerHTML = `
        <div style="width:100%;max-width:480px;">
          <!-- Location & time -->
          <div style="text-align:center;margin-bottom:8px;opacity:.6;font-size:12px;letter-spacing:.04em;">
            📍 ${locationName} &nbsp;·&nbsp; Updated ${timeStr}
          </div>

          <!-- Big AQI number -->
          <div style="text-align:center;margin-bottom:8px;">
            <div style="
              display:inline-flex;align-items:center;justify-content:center;
              width:130px;height:130px;border-radius:50%;
              background:${meta.bg};color:${meta.fg};
              box-shadow:0 4px 32px ${meta.bg}88;
              flex-direction:column;
            ">
              <span style="font-size:52px;font-weight:800;line-height:1;">${aqi}</span>
              <span style="font-size:11px;font-weight:600;letter-spacing:.06em;opacity:.85;">EAQI</span>
            </div>
          </div>

          <!-- Label & description -->
          <div style="text-align:center;margin-bottom:16px;">
            <div style="font-size:22px;font-weight:700;color:${meta.bg};margin-bottom:4px;">${meta.label}</div>
            <div style="font-size:13px;line-height:1.5;opacity:.75;max-width:340px;margin:0 auto;">${meta.desc}</div>
          </div>

          <!-- Scale bar -->
          <div style="margin-bottom:24px;">
            <div style="display:flex;height:8px;border-radius:4px;overflow:hidden;margin-bottom:4px;">
              ${segments.map(s => `<div style="flex:1;background:${s.color};"></div>`).join('')}
            </div>
            <div style="position:relative;height:18px;">
              <div style="position:absolute;left:${scalePct}%;transform:translateX(-50%);font-size:10px;font-weight:700;color:${meta.bg};white-space:nowrap;">▲ ${aqi}</div>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:9px;opacity:.5;margin-top:2px;">
              <span>0</span><span>20</span><span>40</span><span>60</span><span>80</span><span>100</span><span>120+</span>
            </div>
          </div>

          <!-- Divider -->
          <div style="border-top:1px solid ${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.1)'};margin-bottom:20px;"></div>

          <!-- Pollutants -->
          <div style="font-size:11px;font-weight:700;letter-spacing:.08em;opacity:.5;margin-bottom:12px;text-transform:uppercase;">Pollutants</div>
          ${pollutantBar('PM₂.₅ – Fine Particles', c.pm2_5, u.pm2_5, 75, '#f44336')}
          ${pollutantBar('PM₁₀ – Coarse Particles', c.pm10, u.pm10, 150, '#ff9800')}
          ${pollutantBar('NO₂ – Nitrogen Dioxide', c.nitrogen_dioxide, u.nitrogen_dioxide, 200, '#9c27b0')}
          ${pollutantBar('O₃ – Ozone', c.ozone, u.ozone, 180, '#2196f3')}
          ${pollutantBar('SO₂ – Sulphur Dioxide', c.sulphur_dioxide, u.sulphur_dioxide, 350, '#ff5722')}
          ${pollutantBar('CO – Carbon Monoxide', c.carbon_monoxide, u.carbon_monoxide, 4000, '#795548')}

          <!-- Attribution -->
          <div style="text-align:center;margin-top:16px;font-size:10px;opacity:.35;">Source: Open-Meteo Air Quality API · European AQI</div>
        </div>
      `;
    }).catch(err => {
      root.innerHTML = `<div style="color:#f44336;font-size:13px;">Failed to load air quality data: ${err.message}</div>`;
    });
  }

  // Geolocation
  if (!navigator.geolocation) {
    // Fallback: London
    root.innerHTML = `<div style="opacity:.5;font-size:13px;">Geolocation unavailable — showing London.</div>`;
    setTimeout(() => render_data(51.5074, -0.1278, 'London, UK'), 500);
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      root.innerHTML = `<div style="opacity:.5;font-size:14px;">Fetching air quality…</div>`;
      // Reverse geocode via open-meteo geocoding (name lookup by coord not supported; use a simple label)
      // Use Open-Meteo's forecast endpoint to get timezone/city info via a nearby search
      ctx.data.http({
        url: `https://nominatim.openstreetmap.org/reverse?lat=${latitude}&lon=${longitude}&format=json`,
        cacheSeconds: 3600
      }).then(geo => {
        let locationName = `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`;
        if (geo.data?.address) {
          const a = geo.data.address;
          locationName = a.city || a.town || a.village || a.county || a.state || locationName;
          if (a.country) locationName += `, ${a.country}`;
        }
        render_data(latitude, longitude, locationName);
      }).catch(() => {
        render_data(latitude, longitude, `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`);
      });
    },
    (err) => {
      root.innerHTML = `<div style="opacity:.5;font-size:13px;">Location access denied — showing London.</div>`;
      setTimeout(() => render_data(51.5074, -0.1278, 'London, UK'), 800);
    },
    { timeout: 8000, maximumAge: 60000 }
  );
}
