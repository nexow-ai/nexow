export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const el = ctx.mount;

  // --- Styles ---
  el.innerHTML = '';
  el.style.cssText = `font-family:system-ui,sans-serif;overflow:auto;background:${colors.background};color:${colors.text};box-sizing:border-box;padding:0;`;

  // Loading state
  const loading = document.createElement('div');
  loading.style.cssText = `display:flex;align-items:center;justify-content:center;height:100%;font-size:14px;color:${colors.text};opacity:.6;`;
  loading.textContent = 'Locating you…';
  el.appendChild(loading);

  // --- AQI scale (European AQI) ---
  const AQI_BANDS = [
    { max: 20,  label: 'Good',        color: '#50C878', text: 'Air quality is excellent. No health risk.' },
    { max: 40,  label: 'Fair',        color: '#B0D85B', text: 'Air quality is acceptable. Sensitive groups may notice mild effects.' },
    { max: 60,  label: 'Moderate',    color: '#FFD700', text: 'Members of sensitive groups may experience health effects.' },
    { max: 80,  label: 'Poor',        color: '#FF8C00', text: 'Everyone may begin to experience health effects.' },
    { max: 100, label: 'Very Poor',   color: '#FF4444', text: 'Health alert: everyone may experience serious effects.' },
    { max: Infinity, label: 'Extremely Poor', color: '#8B0000', text: 'Health warning: emergency conditions for the entire population.' },
  ];

  function getAqiBand(aqi) {
    return AQI_BANDS.find(b => aqi <= b.max) || AQI_BANDS[AQI_BANDS.length - 1];
  }

  // --- Pollutant definitions ---
  const POLLUTANTS = [
    { key: 'pm2_5',           label: 'PM2.5',           desc: 'Fine particles' },
    { key: 'pm10',            label: 'PM10',            desc: 'Coarse particles' },
    { key: 'ozone',           label: 'O₃',              desc: 'Ozone' },
    { key: 'nitrogen_dioxide',label: 'NO₂',             desc: 'Nitrogen dioxide' },
    { key: 'sulphur_dioxide', label: 'SO₂',             desc: 'Sulphur dioxide' },
    { key: 'carbon_monoxide', label: 'CO',              desc: 'Carbon monoxide' },
  ];

  // Bar widths: rough % of max "bad" reference value for visual context
  const POLLUTANT_MAX = { pm2_5: 75, pm10: 150, ozone: 240, nitrogen_dioxide: 200, sulphur_dioxide: 350, carbon_monoxide: 15400 };

  function geolocate() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) { reject(new Error('Geolocation not supported by your browser.')); return; }
      navigator.geolocation.getCurrentPosition(
        pos => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
        err => reject(new Error('Location access denied. Please allow location access and reload.')),
        { timeout: 10000 }
      );
    });
  }

  let lat, lon, locationName = '';

  try {
    ({ lat, lon } = await geolocate());
  } catch (e) {
    el.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;padding:24px;text-align:center;font-size:14px;color:${colors.text};opacity:.7;">${e.message}</div>`;
    return;
  }

  loading.textContent = 'Fetching air quality…';

  // Reverse geocode for display name
  try {
    const geoRes = await ctx.data.http({
      url: `https://geocoding-api.open-meteo.com/v1/search?name=${lat.toFixed(2)},${lon.toFixed(2)}&count=1&language=en`,
      cacheSeconds: 300
    });
    // Fallback: use reverse geocode via open-meteo isn't available, skip label
  } catch (_) {}

  // Try a simple reverse-geocode approach
  try {
    const rgRes = await ctx.data.http({
      url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`,
      cacheSeconds: 300,
      headers: { 'Accept-Language': 'en' }
    });
    if (rgRes.status === 200 && rgRes.data) {
      const a = rgRes.data.address || {};
      locationName = a.city || a.town || a.village || a.county || a.state || rgRes.data.display_name?.split(',')[0] || '';
    }
  } catch (_) {}

  // Fetch air quality
  const aqUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=european_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide&hourly=european_aqi&timezone=auto&forecast_days=1`;

  const res = await ctx.data.http({ url: aqUrl, cacheSeconds: 300 });

  if (res.status !== 200) {
    el.innerHTML = `<div style="padding:20px;color:${colors.text}">Error fetching air quality: HTTP ${res.status}. ${res.data?.reason || ''}</div>`;
    return;
  }

  if (res.data?.error) {
    el.innerHTML = `<div style="padding:20px;color:${colors.text}">API error: ${res.data.reason}</div>`;
    return;
  }

  const cur = res.data.current;
  const units = res.data.current_units;
  const aqi = cur.european_aqi ?? 0;
  const band = getAqiBand(aqi);

  // Build UI
  el.innerHTML = '';
  el.style.padding = '0';

  const wrap = document.createElement('div');
  wrap.style.cssText = `min-height:100%;display:flex;flex-direction:column;box-sizing:border-box;padding:16px;gap:12px;`;

  // --- Header ---
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px;`;
  header.innerHTML = `
    <div style="font-size:13px;font-weight:600;opacity:.6;letter-spacing:.04em;text-transform:uppercase;">Air Quality</div>
    <div style="font-size:12px;opacity:.5;">${locationName ? `📍 ${locationName}` : `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`} · ${new Date(cur.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
  `;
  wrap.appendChild(header);

  // --- Big AQI card ---
  const card = document.createElement('div');
  card.style.cssText = `border-radius:16px;padding:20px 24px;background:${band.color}22;border:2px solid ${band.color};display:flex;flex-direction:column;gap:6px;`;

  const aqiRow = document.createElement('div');
  aqiRow.style.cssText = `display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;`;
  aqiRow.innerHTML = `
    <div style="font-size:72px;font-weight:800;line-height:1;color:${band.color};font-variant-numeric:tabular-nums;">${aqi}</div>
    <div style="display:flex;flex-direction:column;gap:2px;padding-bottom:8px;">
      <div style="font-size:22px;font-weight:700;color:${band.color};">${band.label}</div>
      <div style="font-size:12px;opacity:.55;font-weight:500;">European AQI</div>
    </div>
  `;
  card.appendChild(aqiRow);

  const desc = document.createElement('div');
  desc.style.cssText = `font-size:14px;opacity:.8;line-height:1.5;max-width:480px;`;
  desc.textContent = band.text;
  card.appendChild(desc);
  wrap.appendChild(card);

  // --- Colour scale bar ---
  const scaleWrap = document.createElement('div');
  scaleWrap.style.cssText = `display:flex;flex-direction:column;gap:4px;`;
  const scaleLabel = document.createElement('div');
  scaleLabel.style.cssText = `font-size:11px;opacity:.5;font-weight:600;letter-spacing:.04em;text-transform:uppercase;`;
  scaleLabel.textContent = 'Index scale';
  scaleWrap.appendChild(scaleLabel);

  const scaleBar = document.createElement('div');
  scaleBar.style.cssText = `display:flex;border-radius:8px;overflow:hidden;height:10px;`;
  const scaleNames = document.createElement('div');
  scaleNames.style.cssText = `display:flex;`;

  AQI_BANDS.filter(b => b.max !== Infinity).forEach((b, i) => {
    const seg = document.createElement('div');
    seg.style.cssText = `flex:1;background:${b.color};position:relative;`;
    // Marker for current value
    if (aqi <= b.max && (i === 0 || aqi > AQI_BANDS[i - 1].max)) {
      const marker = document.createElement('div');
      const pct = i === 0 ? ((aqi / b.max) * 100)
        : (((aqi - AQI_BANDS[i - 1].max) / (b.max - AQI_BANDS[i - 1].max)) * 100);
      marker.style.cssText = `position:absolute;top:-3px;left:${Math.min(pct, 95)}%;width:4px;height:16px;border-radius:2px;background:${colors.text};transform:translateX(-50%);box-shadow:0 0 4px rgba(0,0,0,.4);`;
      seg.appendChild(marker);
    }
    scaleBar.appendChild(seg);

    const nm = document.createElement('div');
    nm.style.cssText = `flex:1;font-size:9px;opacity:.5;padding-top:2px;overflow:hidden;white-space:nowrap;`;
    nm.textContent = b.label;
    scaleNames.appendChild(nm);
  });

  scaleWrap.appendChild(scaleBar);
  scaleWrap.appendChild(scaleNames);
  wrap.appendChild(scaleWrap);

  // --- Pollutants grid ---
  const pollLabel = document.createElement('div');
  pollLabel.style.cssText = `font-size:11px;opacity:.5;font-weight:600;letter-spacing:.04em;text-transform:uppercase;margin-top:4px;`;
  pollLabel.textContent = 'Pollutants';
  wrap.appendChild(pollLabel);

  const grid = document.createElement('div');
  grid.style.cssText = `display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;`;

  POLLUTANTS.forEach(p => {
    const val = cur[p.key];
    const unit = units[p.key] || 'μg/m³';
    const maxRef = POLLUTANT_MAX[p.key] || 100;
    const pct = val != null ? Math.min((val / maxRef) * 100, 100) : 0;

    const tile = document.createElement('div');
    tile.style.cssText = `background:${dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)'};border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;`;

    tile.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;">
        <div>
          <div style="font-size:13px;font-weight:700;">${p.label}</div>
          <div style="font-size:10px;opacity:.45;">${p.desc}</div>
        </div>
        <div style="font-size:16px;font-weight:700;font-variant-numeric:tabular-nums;">${val != null ? (val >= 100 ? Math.round(val) : val.toFixed(1)) : '—'}<span style="font-size:10px;font-weight:400;opacity:.5;margin-left:2px;">${val != null ? unit : ''}</span></div>
      </div>
      <div style="background:${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.1)'};border-radius:4px;height:4px;overflow:hidden;">
        <div style="width:${pct}%;height:100%;border-radius:4px;background:${band.color};transition:width .4s ease;"></div>
      </div>
    `;
    grid.appendChild(tile);
  });

  wrap.appendChild(grid);

  // Footer
  const footer = document.createElement('div');
  footer.style.cssText = `font-size:10px;opacity:.35;margin-top:auto;padding-top:8px;`;
  footer.textContent = 'Source: Open-Meteo Air Quality API (European AQI) · Updates every hour';
  wrap.appendChild(footer);

  el.appendChild(wrap);
}
