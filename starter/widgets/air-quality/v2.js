export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ──────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    overflow-y: auto;
    height: 100%;
    box-sizing: border-box;
    padding: 16px;
  `;

  const show = (html) => { ctx.mount.innerHTML = html; };
  show(`<div style="display:flex;align-items:center;justify-content:center;height:100%;color:${colors.text};opacity:.6">Locating you…</div>`);

  // ── AQI colour / label helpers ───────────────────────────────────────────────
  const AQI_BANDS = [
    { max: 20,  color: '#50c878', label: 'Good',        desc: 'Air quality is excellent. No health risks — enjoy the outdoors.' },
    { max: 40,  color: '#a8d500', label: 'Fair',        desc: 'Air quality is acceptable. Unusually sensitive individuals may notice minor effects.' },
    { max: 60,  color: '#f7c948', label: 'Moderate',    desc: 'Members of sensitive groups may experience health effects. The general public is less likely to be affected.' },
    { max: 80,  color: '#f47b20', label: 'Poor',        desc: 'Everyone may begin to experience health effects. Sensitive groups should limit prolonged outdoor exertion.' },
    { max: 100, color: '#e53935', label: 'Very Poor',   desc: 'Health warnings of emergency conditions. Everyone should avoid prolonged outdoor exertion.' },
    { max: 999, color: '#7b1fa2', label: 'Extremely Poor', desc: 'Serious health effects for everyone. Avoid all outdoor activities if possible.' },
  ];

  function aqiBand(v) {
    return AQI_BANDS.find(b => v <= b.max) || AQI_BANDS[AQI_BANDS.length - 1];
  }

  // Pollutant sub-index keys, display names, units
  const POLLUTANTS = [
    { key: 'pm2_5',            aqiKey: 'european_aqi_pm2_5',            name: 'PM2.5',  unit: 'μg/m³' },
    { key: 'pm10',             aqiKey: 'european_aqi_pm10',             name: 'PM10',   unit: 'μg/m³' },
    { key: 'ozone',            aqiKey: 'european_aqi_ozone',            name: 'O₃',     unit: 'μg/m³' },
    { key: 'nitrogen_dioxide', aqiKey: 'european_aqi_nitrogen_dioxide', name: 'NO₂',   unit: 'μg/m³' },
    { key: 'sulphur_dioxide',  aqiKey: 'european_aqi_sulphur_dioxide',  name: 'SO₂',   unit: 'μg/m³' },
    { key: 'carbon_monoxide',  aqiKey: null,                            name: 'CO',    unit: 'μg/m³' },
  ];

  // ── Geolocation ─────────────────────────────────────────────────────────────
  let lat, lon, locationName = 'Your location';

  try {
    const pos = await new Promise((res, rej) =>
      navigator.geolocation.getCurrentPosition(res, rej, { timeout: 8000 })
    );
    lat = pos.coords.latitude;
    lon = pos.coords.longitude;
  } catch (e) {
    // fallback: London
    lat = 51.505; lon = -0.09;
    locationName = 'London (default)';
  }

  // Reverse geocode (Nominatim)
  try {
    const geo = await ctx.data.http({
      url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`,
      headers: { 'Accept-Language': 'en' },
      cacheSeconds: 300,
    });
    if (geo.status === 200 && geo.data) {
      const a = geo.data.address || {};
      locationName = a.city || a.town || a.village || a.county || geo.data.display_name?.split(',')[0] || locationName;
    }
  } catch (_) {}

  // ── Fetch air quality (past 1 day + current day) ─────────────────────────────
  const aqVars = [
    'pm2_5','pm10','ozone','nitrogen_dioxide','sulphur_dioxide','carbon_monoxide',
    'european_aqi',
    'european_aqi_pm2_5','european_aqi_pm10','european_aqi_ozone',
    'european_aqi_nitrogen_dioxide','european_aqi_sulphur_dioxide',
  ].join(',');

  const aqUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&hourly=${aqVars}&timezone=auto&past_days=1&forecast_days=1`;

  const aq = await ctx.data.http({ url: aqUrl, cacheSeconds: 300 });

  if (aq.status !== 200 || !aq.data?.hourly) {
    show(`<div style="padding:24px;color:${colors.text}">Failed to load air quality data (${aq.status}).</div>`);
    return;
  }

  const h = aq.data.hourly;
  const times = h.time;
  const now = new Date();

  // Find index closest to now (local ISO strings)
  const nowStr = now.toISOString().slice(0, 13); // "2026-08-09T14"
  let nowIdx = times.findIndex(t => t.startsWith(nowStr));
  if (nowIdx < 0) nowIdx = times.length - 25; // fallback
  if (nowIdx < 0) nowIdx = 0;

  // Current values
  const currentAQI  = h.european_aqi?.[nowIdx] ?? 0;
  const band        = aqiBand(currentAQI);

  // ── Determine dominant pollutant ─────────────────────────────────────────────
  const subIndices = POLLUTANTS
    .filter(p => p.aqiKey && h[p.aqiKey])
    .map(p => ({ name: p.name, val: h[p.aqiKey][nowIdx] ?? 0 }));
  subIndices.sort((a, b) => b.val - a.val);
  const dominant = subIndices[0] || null;

  // ── Last 24 hours trend (up to 24 values ending at nowIdx) ──────────────────
  const trendStart = Math.max(0, nowIdx - 23);
  const trendVals  = h.european_aqi?.slice(trendStart, nowIdx + 1) ?? [];
  const trendTimes = times.slice(trendStart, nowIdx + 1);

  // ── Build the UI ─────────────────────────────────────────────────────────────
  const cardBg  = dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)';
  const border  = dark ? 'rgba(255,255,255,0.1)'  : 'rgba(0,0,0,0.1)';

  // Colour scale bar segments
  const scaleHtml = AQI_BANDS.map((b, i) => {
    const prev = AQI_BANDS[i - 1]?.max ?? 0;
    const pct  = ((Math.min(b.max, 100) - Math.min(prev, 100)) / 100) * 100;
    return `<div style="flex:${pct};background:${b.color};height:8px;border-radius:${i===0?'4px 0 0 4px':i===AQI_BANDS.length-1?'0 4px 4px 0':'0'}"></div>`;
  }).join('');

  // Marker position (0–100 range, capped)
  const markerPct = Math.min(100, (currentAQI / 100) * 100);

  // Trend SVG sparkline
  let sparkSvg = '';
  if (trendVals.length > 1) {
    const W = 300, H = 52, PAD = 4;
    const vals = trendVals.filter(v => v != null);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals, minV + 1);
    const xScale = (i) => PAD + (i / (vals.length - 1)) * (W - PAD * 2);
    const yScale = (v) => H - PAD - ((v - minV) / (maxV - minV)) * (H - PAD * 2);

    const pts = vals.map((v, i) => `${xScale(i).toFixed(1)},${yScale(v).toFixed(1)}`).join(' ');

    // Gradient fill
    const gradId = 'aqiGrad';
    // colour stops from band colours along trend
    const fillPts = `${xScale(0).toFixed(1)},${H} ${pts} ${xScale(vals.length-1).toFixed(1)},${H}`;

    const hourLabels = [0, Math.floor(vals.length / 2), vals.length - 1].map(i => {
      const t = trendTimes[i];
      if (!t) return '';
      const hr = t.slice(11, 16);
      const x  = xScale(i);
      return `<text x="${x}" y="${H + 14}" text-anchor="middle" fill="${colors.text}" opacity=".45" font-size="9">${hr}</text>`;
    }).join('');

    sparkSvg = `
      <svg width="100%" viewBox="0 0 ${W} ${H + 18}" preserveAspectRatio="none" style="overflow:visible;display:block">
        <defs>
          <linearGradient id="${gradId}" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stop-color="${band.color}" stop-opacity=".35"/>
            <stop offset="100%" stop-color="${band.color}" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <polygon points="${fillPts}" fill="url(#${gradId})"/>
        <polyline points="${pts}" fill="none" stroke="${band.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        <circle cx="${xScale(vals.length-1)}" cy="${yScale(vals[vals.length-1])}" r="3.5" fill="${band.color}"/>
        ${hourLabels}
      </svg>`;
  }

  // Pollutant cards
  const pollutantCards = POLLUTANTS.map(p => {
    const conc = h[p.key]?.[nowIdx];
    const subAqi = p.aqiKey ? (h[p.aqiKey]?.[nowIdx] ?? 0) : null;
    const isDominant = dominant && p.name === dominant.name;

    // bar fill relative to band max for concentration
    const barPct = subAqi != null ? Math.min(100, subAqi) : 0;
    const barColor = subAqi != null ? aqiBand(subAqi).color : colors.grid;

    return `
      <div style="
        background:${cardBg};
        border:1px solid ${isDominant ? band.color : border};
        border-radius:10px;
        padding:10px 12px;
        position:relative;
        min-width:0;
        ${isDominant ? `box-shadow:0 0 0 2px ${band.color}44` : ''}
      ">
        ${isDominant ? `<div style="position:absolute;top:6px;right:8px;font-size:9px;font-weight:700;letter-spacing:.04em;color:${band.color};text-transform:uppercase">driver</div>` : ''}
        <div style="font-size:11px;font-weight:600;opacity:.55;margin-bottom:4px">${p.name}</div>
        <div style="font-size:18px;font-weight:700;line-height:1">
          ${conc != null ? conc.toFixed(1) : '—'}
          <span style="font-size:10px;font-weight:400;opacity:.5"> ${p.unit}</span>
        </div>
        ${subAqi != null ? `
          <div style="margin-top:7px;height:4px;border-radius:2px;background:${dark?'rgba(255,255,255,.1)':'rgba(0,0,0,.1)'}">
            <div style="width:${barPct}%;max-width:100%;height:100%;border-radius:2px;background:${barColor};transition:width .5s"></div>
          </div>
          <div style="font-size:9px;opacity:.4;margin-top:3px">EAQI ${subAqi}</div>
        ` : ''}
      </div>`;
  }).join('');

  ctx.mount.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:14px;min-height:100%;box-sizing:border-box">

      <!-- Header -->
      <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px">
        <div style="font-size:13px;font-weight:600;opacity:.55">📍 ${locationName}</div>
        <div style="font-size:11px;opacity:.4">European AQI</div>
      </div>

      <!-- Big number + trend -->
      <div style="
        background:${cardBg};
        border:1px solid ${border};
        border-radius:14px;
        padding:18px 20px 14px;
      ">
        <div style="display:flex;align-items:flex-end;gap:16px;flex-wrap:wrap">
          <!-- AQI number -->
          <div>
            <div style="
              font-size:clamp(56px,14vw,88px);
              font-weight:800;
              line-height:1;
              color:${band.color};
              letter-spacing:-2px;
            ">${currentAQI}</div>
            <div style="font-size:16px;font-weight:700;color:${band.color};margin-top:2px">${band.label}</div>
            ${dominant ? `
              <div style="font-size:12px;opacity:.6;margin-top:4px">
                Driven by <strong style="color:${band.color}">${dominant.name}</strong> (EAQI ${dominant.val})
              </div>` : ''}
          </div>

          <!-- Description -->
          <div style="flex:1;min-width:160px;font-size:13px;line-height:1.55;opacity:.7;padding-bottom:4px">
            ${band.desc}
          </div>
        </div>

        <!-- 24h trend sparkline -->
        ${trendVals.length > 1 ? `
          <div style="margin-top:14px">
            <div style="font-size:10px;opacity:.4;margin-bottom:4px;font-weight:600;letter-spacing:.05em;text-transform:uppercase">Past 24 hours</div>
            ${sparkSvg}
          </div>` : ''}

        <!-- Colour scale bar -->
        <div style="margin-top:12px;position:relative">
          <div style="display:flex;border-radius:4px;overflow:hidden">${scaleHtml}</div>
          <div style="position:relative;height:14px">
            <div style="position:absolute;left:${markerPct}%;transform:translateX(-50%);top:2px;width:10px;height:10px;border-radius:50%;background:${band.color};border:2px solid ${colors.background}"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:9px;opacity:.4;margin-top:2px">
            ${AQI_BANDS.map(b => `<span>${b.label}</span>`).join('')}
          </div>
        </div>
      </div>

      <!-- Pollutant grid -->
      <div style="
        display:grid;
        grid-template-columns:repeat(auto-fill,minmax(120px,1fr));
        gap:10px;
      ">
        ${pollutantCards}
      </div>

    </div>
  `;
}
