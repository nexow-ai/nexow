export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── DOM skeleton ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;box-sizing:border-box;overflow:hidden`;

  ctx.mount.innerHTML = `
    <style>
      .aq-root{display:flex;flex-direction:column;height:100%;padding:14px 16px;gap:10px;box-sizing:border-box}
      .aq-header{display:flex;align-items:center;gap:8px;flex-shrink:0}
      .aq-city-btn{background:none;border:1px solid ${colors.grid};border-radius:6px;color:${colors.text};padding:3px 9px;font-size:12px;cursor:pointer;white-space:nowrap}
      .aq-city-btn:hover{border-color:${colors.accent}}
      .aq-location{font-size:13px;font-weight:600;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .aq-timestamp{font-size:11px;opacity:.55;flex-shrink:0}
      .aq-hero{display:flex;align-items:center;gap:14px;flex-shrink:0}
      .aq-index-wrap{display:flex;flex-direction:column;align-items:center;gap:2px}
      .aq-index{font-size:72px;font-weight:800;line-height:1;letter-spacing:-2px}
      .aq-label-wrap{display:flex;flex-direction:column;gap:3px;flex:1}
      .aq-category{font-size:22px;font-weight:700;line-height:1.1}
      .aq-description{font-size:12px;opacity:.75;line-height:1.4}
      .aq-driver{font-size:11px;margin-top:4px;padding:3px 8px;border-radius:4px;display:inline-block;background:${dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.06)'}}
      .aq-trend-wrap{flex-shrink:0}
      .aq-trend-label{font-size:10px;opacity:.5;margin-bottom:2px}
      canvas.aq-trend{display:block;width:100%;height:52px}
      .aq-pollutants{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:7px;overflow-y:auto;flex:1;min-height:0}
      .aq-pill{border-radius:8px;padding:8px 10px;background:${dark?'rgba(255,255,255,.06)':'rgba(0,0,0,.04)'};display:flex;flex-direction:column;gap:3px}
      .aq-pill-name{font-size:10px;opacity:.6;text-transform:uppercase;letter-spacing:.5px}
      .aq-pill-val{font-size:18px;font-weight:700;line-height:1}
      .aq-pill-unit{font-size:9px;opacity:.5}
      .aq-pill-bar{height:3px;border-radius:2px;margin-top:4px}
      .aq-search-overlay{position:absolute;inset:0;background:${colors.background};z-index:10;display:flex;flex-direction:column;padding:20px;gap:12px;box-sizing:border-box}
      .aq-search-title{font-size:15px;font-weight:700}
      .aq-search-row{display:flex;gap:8px}
      .aq-search-input{flex:1;background:${dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.06)'};border:1px solid ${colors.grid};border-radius:8px;color:${colors.text};padding:8px 12px;font-size:14px;outline:none}
      .aq-search-input:focus{border-color:${colors.accent}}
      .aq-search-btn{background:${colors.accent};color:#fff;border:none;border-radius:8px;padding:8px 16px;font-size:14px;cursor:pointer;font-weight:600}
      .aq-results{display:flex;flex-direction:column;gap:6px;overflow-y:auto}
      .aq-result-item{padding:8px 12px;border-radius:8px;cursor:pointer;font-size:13px;background:${dark?'rgba(255,255,255,.05)':'rgba(0,0,0,.04)'};}
      .aq-result-item:hover{background:${dark?'rgba(255,255,255,.12)':'rgba(0,0,0,.09)'}}
      .aq-result-sub{font-size:11px;opacity:.55;margin-top:2px}
      .aq-msg{display:flex;align-items:center;justify-content:center;height:100%;font-size:13px;opacity:.6;text-align:center;padding:20px}
    </style>
    <div class="aq-root" id="aqRoot">
      <div class="aq-msg">Detecting your location…</div>
    </div>
  `;

  ctx.mount.style.position = 'relative';

  const root = ctx.mount.querySelector('#aqRoot');

  // ── AQI scale helpers ─────────────────────────────────────────────────────
  const AQI_SCALE = [
    { max:20,  label:'Good',          desc:'Air quality is excellent. No health risk.', color:'#4ade80' },
    { max:40,  label:'Fair',          desc:'Air quality is acceptable. Sensitive individuals may notice minor effects.', color:'#a3e635' },
    { max:60,  label:'Moderate',      desc:'Some pollutants may affect sensitive groups. General public less likely to be affected.', color:'#facc15' },
    { max:80,  label:'Poor',          desc:'Everyone may begin to experience health effects. Sensitive groups are at higher risk.', color:'#fb923c' },
    { max:100, label:'Very Poor',     desc:'Health alert — significant effects for everyone, severe effects for sensitive groups.', color:'#f87171' },
    { max:Infinity, label:'Extremely Poor', desc:'Emergency conditions — the entire population is seriously affected.', color:'#c084fc' },
  ];

  function aqiMeta(val) {
    return AQI_SCALE.find(s => val <= s.max) || AQI_SCALE[AQI_SCALE.length - 1];
  }

  // ── Pollutant driving calculation ─────────────────────────────────────────
  // EU AQI sub-index thresholds (μg/m³ mapped to 0-100 EAQI bands)
  function pollutantSubIndex(name, val) {
    const tables = {
      pm2_5:           [[0,10],[10,20],[20,25],[25,50],[50,75],[75,800]],
      pm10:            [[0,20],[20,40],[40,50],[50,100],[100,150],[150,1200]],
      nitrogen_dioxide:[[0,40],[40,90],[90,120],[120,230],[230,340],[340,1000]],
      ozone:           [[0,60],[60,100],[100,130],[130,240],[240,380],[380,800]],
      carbon_monoxide: [[0,4400],[4400,9400],[9400,12400],[12400,15400],[15400,30000],[30000,100000]],
    };
    const bands = tables[name]; if(!bands) return 0;
    for(let i=0;i<bands.length;i++) if(val < bands[i][1]) return (i/5)*100;
    return 100;
  }

  // ── Pollutant display config ──────────────────────────────────────────────
  const POLLUTANTS = [
    { key:'pm2_5',            label:'PM2.5',  maxDisplay:75  },
    { key:'pm10',             label:'PM10',   maxDisplay:150 },
    { key:'nitrogen_dioxide', label:'NO₂',    maxDisplay:200 },
    { key:'ozone',            label:'O₃',     maxDisplay:180 },
    { key:'carbon_monoxide',  label:'CO',     maxDisplay:15000 },
  ];

  // ── Format timestamp ──────────────────────────────────────────────────────
  function formatTime(isoStr) {
    if (!isoStr) return '';
    // Parse as local (no Z suffix)
    const d = new Date(isoStr);
    if (isNaN(d)) return isoStr;
    return d.toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
  }

  // ── Draw trend sparkline ──────────────────────────────────────────────────
  function drawTrend(canvas, times, values, currentColor) {
    const w = canvas.offsetWidth * devicePixelRatio || 300;
    const h = canvas.offsetHeight * devicePixelRatio || 52;
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d');
    const valid = values.filter(v => v !== null && v !== undefined);
    if (!valid.length) return;
    const min = Math.min(...valid), max = Math.max(...valid);
    const range = max - min || 1;
    const pad = { l:4, r:4, t:6, b:16 };
    const pts = values.map((v, i) => {
      if (v === null || v === undefined) return null;
      return {
        x: pad.l + (i / (values.length - 1)) * (w - pad.l - pad.r),
        y: pad.t + (1 - (v - min) / range) * (h - pad.t - pad.b)
      };
    }).filter(Boolean);

    // Gradient fill
    const grad = g.createLinearGradient(0, pad.t, 0, h - pad.b);
    grad.addColorStop(0, currentColor + '66');
    grad.addColorStop(1, currentColor + '00');
    g.beginPath();
    pts.forEach((p, i) => i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y));
    g.lineTo(pts[pts.length-1].x, h - pad.b);
    g.lineTo(pts[0].x, h - pad.b);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // Line
    g.beginPath();
    pts.forEach((p, i) => i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y));
    g.strokeStyle = currentColor;
    g.lineWidth = 2 * devicePixelRatio;
    g.lineJoin = 'round';
    g.stroke();

    // Dot at last point
    const last = pts[pts.length - 1];
    g.beginPath();
    g.arc(last.x, last.y, 3 * devicePixelRatio, 0, Math.PI * 2);
    g.fillStyle = currentColor;
    g.fill();

    // Time labels at start and end
    g.fillStyle = dark ? 'rgba(255,255,255,.4)' : 'rgba(0,0,0,.35)';
    g.font = `${10 * devicePixelRatio}px system-ui,sans-serif`;
    const t0 = times[0] ? times[0].slice(11,16) : '';
    const tN = times[times.length-1] ? times[times.length-1].slice(11,16) : '';
    g.textAlign = 'left';  g.fillText(t0, pad.l, h);
    g.textAlign = 'right'; g.fillText(tN, w - pad.r, h);
  }

  // ── Render the main UI ────────────────────────────────────────────────────
  function renderUI(data) {
    const { locationName, lat, lng, hourly, units } = data;
    const times  = hourly.time;
    const aqiArr = hourly.european_aqi;

    // Find the last non-null AQI index (the most recent reading)
    let nowIdx = -1;
    for (let i = times.length - 1; i >= 0; i--) {
      if (aqiArr[i] !== null && aqiArr[i] !== undefined) { nowIdx = i; break; }
    }

    const currentAqi   = nowIdx >= 0 ? aqiArr[nowIdx] : null;
    const currentTime  = nowIdx >= 0 ? times[nowIdx]   : null;
    const meta         = currentAqi !== null ? aqiMeta(currentAqi) : null;

    // Driver pollutant
    let driverLabel = '', driverVal = '';
    if (nowIdx >= 0) {
      let best = -1, bestName = '';
      for (const { key, label } of POLLUTANTS) {
        const v = hourly[key]?.[nowIdx];
        if (v == null) continue;
        const si = pollutantSubIndex(key, v);
        if (si > best) { best = si; bestName = label; }
      }
      if (bestName) { driverLabel = bestName; }
    }

    // Build trend slice: last 24 valid hours ending at nowIdx
    const trendTimes  = times.slice(0, nowIdx + 1).slice(-24);
    const trendValues = aqiArr.slice(0, nowIdx + 1).slice(-24);

    root.innerHTML = `
      <div class="aq-header">
        <span class="aq-location" title="${locationName}">${locationName}</span>
        <span class="aq-timestamp">${currentTime ? 'Updated ' + formatTime(currentTime) : 'No timestamp'}</span>
        <button class="aq-city-btn" id="changeCityBtn">📍 Change city</button>
      </div>

      ${currentAqi !== null ? `
      <div class="aq-hero">
        <div class="aq-index-wrap">
          <div class="aq-index" style="color:${meta.color}">${Math.round(currentAqi)}</div>
          <div style="font-size:10px;opacity:.45;margin-top:2px">EAQI</div>
        </div>
        <div class="aq-label-wrap">
          <div class="aq-category" style="color:${meta.color}">${meta.label}</div>
          <div class="aq-description">${meta.desc}</div>
          ${driverLabel ? `<div class="aq-driver">⬆ Driven by <strong>${driverLabel}</strong></div>` : ''}
        </div>
      </div>

      <div class="aq-trend-wrap">
        <div class="aq-trend-label">24-hour trend (EAQI)</div>
        <canvas class="aq-trend" id="trendCanvas" style="height:52px"></canvas>
      </div>
      ` : `<div class="aq-msg">No AQI data available for this location.</div>`}

      <div class="aq-pollutants" id="pollGrid"></div>
    `;

    // Pollutant pills
    const grid = root.querySelector('#pollGrid');
    if (grid && nowIdx >= 0) {
      for (const { key, label, maxDisplay } of POLLUTANTS) {
        const val  = hourly[key]?.[nowIdx];
        const unit = units?.[key] || '';
        if (val == null) continue;
        const pct  = Math.min(val / maxDisplay, 1);
        const si   = pollutantSubIndex(key, val);
        const col  = aqiMeta(si).color;
        const pill = document.createElement('div');
        pill.className = 'aq-pill';
        pill.innerHTML = `
          <div class="aq-pill-name">${label}</div>
          <div class="aq-pill-val" style="color:${col}">${val % 1 === 0 ? val : val.toFixed(1)}</div>
          <div class="aq-pill-unit">${unit}</div>
          <div class="aq-pill-bar" style="background:${col};width:${Math.round(pct*100)}%"></div>
        `;
        grid.appendChild(pill);
      }
    }

    // Draw trend
    const canvas = root.querySelector('#trendCanvas');
    if (canvas && trendValues.some(v => v != null)) {
      requestAnimationFrame(() => {
        canvas.style.width = '100%';
        drawTrend(canvas, trendTimes, trendValues, meta?.color || colors.accent);
      });
    }

    // Change city button
    root.querySelector('#changeCityBtn')?.addEventListener('click', showSearch);
  }

  // ── City search overlay ───────────────────────────────────────────────────
  function showSearch() {
    let overlay = ctx.mount.querySelector('.aq-search-overlay');
    if (overlay) { overlay.remove(); return; }
    overlay = document.createElement('div');
    overlay.className = 'aq-search-overlay';
    overlay.innerHTML = `
      <div class="aq-search-title">Choose a city</div>
      <div class="aq-search-row">
        <input class="aq-search-input" id="cityInput" placeholder="e.g. Tokyo, Lagos, Berlin…" autocomplete="off" />
        <button class="aq-search-btn" id="searchGo">Search</button>
      </div>
      <div class="aq-results" id="cityResults"></div>
    `;
    ctx.mount.appendChild(overlay);

    const input   = overlay.querySelector('#cityInput');
    const go      = overlay.querySelector('#searchGo');
    const results = overlay.querySelector('#cityResults');
    input.focus();

    async function doSearch() {
      const q = input.value.trim();
      if (!q) return;
      results.innerHTML = '<div style="font-size:12px;opacity:.5;padding:8px">Searching…</div>';
      const res = await ctx.data.http({ url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en`, cacheSeconds: 60 });
      if (!res.data?.results?.length) {
        results.innerHTML = '<div style="font-size:12px;opacity:.5;padding:8px">No results found.</div>';
        return;
      }
      results.innerHTML = '';
      for (const hit of res.data.results) {
        const item = document.createElement('div');
        item.className = 'aq-result-item';
        const sub = [hit.admin1, hit.country].filter(Boolean).join(', ');
        item.innerHTML = `<div><strong>${hit.name}</strong></div><div class="aq-result-sub">${sub}</div>`;
        item.addEventListener('click', () => {
          overlay.remove();
          const saved = { name: hit.name + (sub ? ', ' + sub : ''), lat: hit.latitude, lng: hit.longitude };
          ctx.setState({ savedCity: saved });
          fetchAndRender(saved.lat, saved.lng, saved.name);
        });
        results.appendChild(item);
      }
    }

    go.addEventListener('click', doSearch);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
    // click outside to close
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  }

  // ── Fetch + render ────────────────────────────────────────────────────────
  async function fetchAndRender(lat, lng, locationName) {
    root.innerHTML = `<div class="aq-msg">Loading air quality for ${locationName}…</div>`;
    try {
      const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lng}&hourly=pm2_5,pm10,ozone,nitrogen_dioxide,carbon_monoxide,european_aqi&timezone=auto&past_hours=24&forecast_hours=1`;
      const res = await ctx.data.http({ url, cacheSeconds: 300 });
      if (res.status !== 200) {
        root.innerHTML = `<div class="aq-msg">Error ${res.status}: ${res.data?.reason || res.text}</div>`;
        return;
      }
      if (res.data?.error) {
        root.innerHTML = `<div class="aq-msg">${res.data.reason || 'Unknown error from API'}</div>`;
        return;
      }
      renderUI({ locationName, lat, lng, hourly: res.data.hourly, units: res.data.hourly_units });
    } catch (e) {
      root.innerHTML = `<div class="aq-msg">Failed to load: ${e.message}</div>`;
    }
  }

  // ── Boot: use saved city, or geolocate ────────────────────────────────────
  const saved = ctx.state?.savedCity;
  if (saved?.lat && saved?.lng && saved?.name) {
    fetchAndRender(saved.lat, saved.lng, saved.name);
  } else {
    root.innerHTML = `<div class="aq-msg">Detecting your location…</div>`;
    navigator.geolocation.getCurrentPosition(
      async pos => {
        const { latitude: lat, longitude: lng } = pos.coords;
        // Reverse geocode for a display name
        let locationName = `${lat.toFixed(2)}, ${lng.toFixed(2)}`;
        try {
          const geo = await ctx.data.http({ url: `https://geocoding-api.open-meteo.com/v1/search?name=&count=1&language=en&latitude=${lat}&longitude=${lng}`, cacheSeconds: 300 });
          // Open-Meteo geocoding doesn't do reverse; use nominatim-compatible fallback via coords label
        } catch(_) {}
        // Try a simple reverse lookup via Open-Meteo's own approach isn't available;
        // use browser coords label and let user rename if needed
        try {
          const nom = await ctx.data.http({ url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`, cacheSeconds: 300, headers: { 'User-Agent': 'AQWidget/1.0' } });
          if (nom.data?.address) {
            const a = nom.data.address;
            locationName = a.city || a.town || a.village || a.county || nom.data.display_name?.split(',')[0] || locationName;
            if (a.country) locationName += ', ' + a.country;
          }
        } catch(_) {}
        fetchAndRender(lat, lng, locationName);
      },
      err => {
        // Geolocation denied — default to London
        fetchAndRender(51.51, -0.13, 'London, UK');
      },
      { timeout: 8000 }
    );
  }
}
