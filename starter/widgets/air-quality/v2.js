export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const mount = ctx.mount;

  mount.innerHTML = `<div id="root" style="font-family:system-ui,sans-serif;height:100%;display:flex;align-items:center;justify-content:center;color:${colors.text};background:${colors.background};padding:16px;box-sizing:border-box;">
    <div style="opacity:0.6;font-size:14px;">Locating you…</div>
  </div>`;

  // AQI scale definitions
  const AQI_LEVELS = [
    { max: 20,  label: 'Good',           desc: 'Air quality is excellent. No health risk.',                          color: '#50c878' },
    { max: 40,  label: 'Fair',           desc: 'Air quality is acceptable. Minor risk for very sensitive people.',   color: '#a8d400' },
    { max: 60,  label: 'Moderate',       desc: 'Sensitive groups may experience mild effects.',                      color: '#f5c518' },
    { max: 80,  label: 'Poor',           desc: 'Everyone may begin to experience health effects.',                   color: '#ff8c00' },
    { max: 100, label: 'Very Poor',      desc: 'Health alert — everyone may experience serious effects.',            color: '#e53935' },
    { max: 999, label: 'Extremely Poor', desc: 'Emergency conditions. Everyone is affected.',                        color: '#8b008b' },
  ];

  const POLLUTANTS = [
    { key: 'pm2_5',        label: 'PM2.5', unit: 'µg/m³' },
    { key: 'pm10',         label: 'PM10',  unit: 'µg/m³' },
    { key: 'ozone',        label: 'O₃',    unit: 'µg/m³' },
    { key: 'nitrogen_dioxide', label: 'NO₂', unit: 'µg/m³' },
    { key: 'sulphur_dioxide',  label: 'SO₂', unit: 'µg/m³' },
    { key: 'carbon_monoxide',  label: 'CO',  unit: 'µg/m³' },
  ];

  // per-pollutant AQI contribution (rough EU thresholds normalised to 0-100 band)
  const POLLUTANT_THRESHOLDS = {
    pm2_5:             [10, 20, 25, 50, 75],
    pm10:              [20, 40, 50, 100, 150],
    ozone:             [60, 100, 130, 240, 380],
    nitrogen_dioxide:  [40, 90, 120, 230, 340],
    sulphur_dioxide:   [100, 200, 350, 500, 750],
    carbon_monoxide:   [4400, 9400, 12400, 15400, 30400],
  };

  function pollutantAqi(key, val) {
    const t = POLLUTANT_THRESHOLDS[key];
    if (!t || val == null) return 0;
    const bands = [0, 20, 40, 60, 80, 100];
    for (let i = 0; i < t.length; i++) {
      if (val <= t[i]) {
        const lo = i === 0 ? 0 : t[i - 1];
        const hi = t[i];
        const aqiLo = bands[i], aqiHi = bands[i + 1];
        return aqiLo + ((val - lo) / (hi - lo)) * (aqiHi - aqiLo);
      }
    }
    return 100;
  }

  function getLevel(aqi) {
    return AQI_LEVELS.find(l => aqi <= l.max) || AQI_LEVELS[AQI_LEVELS.length - 1];
  }

  function getPos() {
    return new Promise((res, rej) => {
      if (!navigator.geolocation) return rej(new Error('Geolocation not available'));
      navigator.geolocation.getCurrentPosition(
        p => res({ lat: p.coords.latitude, lon: p.coords.longitude }),
        e => rej(new Error('Location access denied — please allow location'))
      );
    });
  }

  let pollInterval;

  async function load() {
    let lat, lon;
    try {
      ({ lat, lon } = await getPos());
    } catch (e) {
      mount.querySelector('#root').innerHTML = `<div style="text-align:center;padding:24px;color:${colors.text};opacity:0.7;font-size:14px;">${e.message}</div>`;
      return;
    }

    // fetch last 48h of data (past_days=2 gives us history + today)
    const vars = [
      'european_aqi',
      'pm2_5','pm10','ozone','nitrogen_dioxide','sulphur_dioxide','carbon_monoxide'
    ].join(',');

    const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&hourly=${vars}&past_days=2&timezone=auto`;

    const resp = await ctx.data.http({ url, cacheSeconds: 300 });
    if (resp.status !== 200) {
      mount.querySelector('#root').innerHTML = `<div style="padding:24px;color:${colors.down};font-size:13px;">API error ${resp.status}: ${resp.text}</div>`;
      return;
    }

    const h = resp.data?.hourly;
    if (!h) {
      mount.querySelector('#root').innerHTML = `<div style="padding:24px;color:${colors.text};opacity:0.6;font-size:13px;">No data returned.</div>`;
      return;
    }

    const times = h.time;
    const nowStr = times[times.length - 1]; // last available hour
    // find index closest to now
    const nowMs = Date.now();
    let bestIdx = times.length - 1;
    let bestDiff = Infinity;
    times.forEach((t, i) => {
      const diff = Math.abs(new Date(t).getTime() - nowMs);
      if (diff < bestDiff) { bestDiff = diff; bestIdx = i; }
    });

    const currentAqi   = h.european_aqi[bestIdx] ?? 0;
    const level        = getLevel(currentAqi);

    // build last 24 h of AQI
    const trend24 = [];
    for (let i = Math.max(0, bestIdx - 23); i <= bestIdx; i++) {
      trend24.push({ time: times[i], aqi: h.european_aqi[i] ?? 0 });
    }

    // current pollutant values
    const pollData = POLLUTANTS.map(p => ({
      ...p,
      value: h[p.key]?.[bestIdx] ?? null,
      aqiContrib: pollutantAqi(p.key, h[p.key]?.[bestIdx]),
    }));

    // find the dominant pollutant (highest AQI contribution)
    const driver = pollData.reduce((a, b) => (b.aqiContrib > a.aqiContrib ? b : a), pollData[0]);

    render_ui(currentAqi, level, trend24, pollData, driver, nowStr);
  }

  function render_ui(aqi, level, trend24, pollData, driver, timeStr) {
    const root = mount.querySelector('#root');

    // Trend sparkline via canvas
    const sparkId = 'spark-' + Date.now();

    // gradient bar stops
    const gradStops = AQI_LEVELS.map((l, i) => {
      const pct = Math.round((i / AQI_LEVELS.length) * 100);
      return `${l.color} ${pct}%`;
    }).join(', ') + `, ${AQI_LEVELS[AQI_LEVELS.length-1].color} 100%`;

    const markerPct = Math.min(100, (aqi / 100) * 100);

    root.innerHTML = `
      <div style="width:100%;max-width:480px;margin:0 auto;display:flex;flex-direction:column;gap:14px;">

        <!-- Top: big AQI -->
        <div style="display:flex;align-items:flex-end;gap:14px;">
          <div style="font-size:clamp(56px,14vw,96px);font-weight:800;line-height:1;color:${level.color};letter-spacing:-2px;">${Math.round(aqi)}</div>
          <div style="padding-bottom:8px;">
            <div style="font-size:18px;font-weight:700;color:${level.color};">${level.label}</div>
            <div style="font-size:11px;color:${colors.text};opacity:0.5;margin-top:2px;">European AQI · ${timeStr?.slice(11,16) || ''}</div>
          </div>
        </div>

        <!-- Description -->
        <div style="font-size:13px;color:${colors.text};opacity:0.8;line-height:1.5;">${level.desc}</div>

        <!-- Driver callout -->
        <div style="background:${level.color}22;border-left:3px solid ${level.color};padding:8px 12px;border-radius:4px;font-size:13px;color:${colors.text};">
          <span style="opacity:0.7;">Driven by </span>
          <strong style="color:${level.color};">${driver.label}</strong>
          <span style="opacity:0.7;"> at ${driver.value != null ? driver.value.toFixed(1) : '—'} ${driver.unit}</span>
        </div>

        <!-- Gradient bar -->
        <div style="position:relative;height:10px;border-radius:5px;background:linear-gradient(to right,${gradStops});margin-top:2px;">
          <div style="position:absolute;top:-3px;left:${markerPct}%;transform:translateX(-50%);width:16px;height:16px;border-radius:50%;background:${level.color};border:2px solid ${dark ? '#222' : '#fff'};box-shadow:0 1px 4px rgba(0,0,0,0.4);"></div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:10px;opacity:0.45;margin-top:-8px;">
          <span>Good</span><span>Fair</span><span>Moderate</span><span>Poor</span><span>Very Poor</span><span>Extremely Poor</span>
        </div>

        <!-- Trend sparkline -->
        <div style="margin-top:2px;">
          <div style="font-size:11px;opacity:0.5;margin-bottom:4px;">Last 24 h</div>
          <canvas id="${sparkId}" height="48" style="width:100%;height:48px;border-radius:4px;"></canvas>
        </div>

        <!-- Pollutants grid -->
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:2px;">
          ${pollData.map(p => {
            const pLevel = getLevel(p.aqiContrib);
            const isDriver = p.key === driver.key;
            return `<div style="background:${dark ? '#ffffff0f' : '#0000000a'};border-radius:8px;padding:10px 12px;${isDriver ? `border:1px solid ${level.color}55;` : 'border:1px solid transparent;'}">
              <div style="font-size:10px;opacity:0.5;font-weight:600;letter-spacing:.5px;">${p.label}${isDriver ? ' ⬆' : ''}</div>
              <div style="font-size:18px;font-weight:700;color:${pLevel.color};margin:2px 0;">${p.value != null ? (p.key === 'carbon_monoxide' ? (p.value/1000).toFixed(2) + ' mg' : p.value.toFixed(1)) : '—'}</div>
              <div style="font-size:10px;opacity:0.45;">${p.key === 'carbon_monoxide' ? 'mg/m³' : p.unit}</div>
            </div>`;
          }).join('')}
        </div>

      </div>
    `;

    // Draw sparkline
    requestAnimationFrame(() => {
      const canvas = document.getElementById(sparkId);
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = canvas.offsetWidth * dpr;
      const w = canvas.width, h = canvas.height;
      const g = canvas.getContext('2d');
      g.scale(dpr, dpr);
      const cw = canvas.offsetWidth, ch = canvas.offsetHeight;

      if (!trend24.length) return;
      const vals = trend24.map(d => d.aqi);
      const minV = 0, maxV = Math.max(100, ...vals);
      const xStep = cw / (vals.length - 1 || 1);

      const toX = i => i * xStep;
      const toY = v => ch - 4 - ((v - minV) / (maxV - minV)) * (ch - 8);

      // fill gradient under line
      const grad = g.createLinearGradient(0, 0, 0, ch);
      grad.addColorStop(0, level.color + '66');
      grad.addColorStop(1, level.color + '00');
      g.beginPath();
      g.moveTo(toX(0), toY(vals[0]));
      vals.forEach((v, i) => { if (i > 0) g.lineTo(toX(i), toY(v)); });
      g.lineTo(toX(vals.length - 1), ch);
      g.lineTo(0, ch);
      g.closePath();
      g.fillStyle = grad;
      g.fill();

      // line
      g.beginPath();
      g.moveTo(toX(0), toY(vals[0]));
      vals.forEach((v, i) => { if (i > 0) g.lineTo(toX(i), toY(v)); });
      g.strokeStyle = level.color;
      g.lineWidth = 2;
      g.lineJoin = 'round';
      g.stroke();

      // hour ticks
      g.fillStyle = colors.text + '44';
      g.font = `${9 * dpr}px system-ui`;
      g.scale(1/dpr, 1/dpr);
      trend24.forEach((d, i) => {
        const hour = d.time?.slice(11, 13);
        if (hour === '00' || hour === '06' || hour === '12' || hour === '18') {
          const x = toX(i) * dpr;
          g.fillText(hour + 'h', x + 2, (ch - 2) * dpr);
        }
      });
    });
  }

  await load();

  pollInterval = setInterval(load, 10 * 60 * 1000);
  ctx.onCleanup(() => clearInterval(pollInterval));
}
