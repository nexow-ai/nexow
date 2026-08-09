export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── styles ──────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: transparent; }
    #aq-root {
      font-family: system-ui, sans-serif;
      color: ${colors.text};
      background: ${colors.background};
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    #aq-root a { color: inherit; }

    /* search bar */
    #search-row {
      display: flex; gap: 6px; padding: 10px 12px 6px;
      flex-shrink: 0;
    }
    #city-input {
      flex: 1; padding: 6px 10px; border-radius: 8px;
      border: 1px solid ${dark ? '#444' : '#ccc'};
      background: ${dark ? '#1e1e1e' : '#f5f5f5'};
      color: ${colors.text}; font-size: 13px;
      outline: none;
    }
    #city-input:focus { border-color: #4c8ef7; }
    #search-btn {
      padding: 6px 12px; border-radius: 8px; border: none;
      background: #4c8ef7; color: #fff; font-size: 13px; cursor: pointer;
    }
    #search-btn:hover { background: #3a7de0; }

    /* scroll area */
    #aq-scroll {
      flex: 1; overflow-y: auto; padding: 0 12px 12px;
    }

    /* hero */
    #hero {
      text-align: center; padding: 10px 0 6px;
    }
    #location-name {
      font-size: 13px; opacity: .65; margin-bottom: 2px;
    }
    #aqi-value {
      font-size: 72px; font-weight: 800; line-height: 1;
    }
    #aqi-label {
      font-size: 15px; font-weight: 600; margin: 2px 0 1px;
    }
    #driver-line {
      font-size: 12px; opacity: .75; margin-bottom: 4px;
    }
    #aqi-desc {
      font-size: 12px; opacity: .7; max-width: 340px;
      margin: 0 auto 6px; line-height: 1.4;
    }
    #timestamp {
      font-size: 11px; opacity: .5; margin-bottom: 8px;
    }

    /* sparkline */
    #spark-wrap {
      margin: 0 auto 10px; width: 100%; max-width: 380px; position: relative;
    }
    #spark-canvas { width: 100%; display: block; border-radius: 6px; }
    #spark-labels {
      display: flex; justify-content: space-between;
      font-size: 10px; opacity: .5; margin-top: 1px; padding: 0 2px;
    }

    /* colour scale */
    #scale-wrap {
      max-width: 380px; margin: 0 auto 10px; position: relative;
    }
    #scale-bar {
      height: 8px; border-radius: 4px;
      background: linear-gradient(to right,#50c878,#a8d700,#ffd700,#ff6600,#cc0000,#800000);
    }
    #scale-pin {
      position: absolute; top: -4px;
      width: 16px; height: 16px; border-radius: 50%;
      border: 2px solid #fff; transform: translateX(-50%);
      transition: left .4s;
      box-shadow: 0 1px 4px rgba(0,0,0,.4);
    }
    #scale-ticks {
      display: flex; justify-content: space-between;
      font-size: 10px; opacity: .5; margin-top: 4px;
    }

    /* pollutant grid */
    #pollutants {
      display: grid; grid-template-columns: repeat(3,1fr); gap: 6px;
      max-width: 420px; margin: 0 auto;
    }
    .pol-card {
      background: ${dark ? '#1e1e1e' : '#f5f5f5'};
      border-radius: 10px; padding: 8px 10px;
      border: 2px solid transparent; transition: border-color .3s;
    }
    .pol-card.driver { border-color: currentColor; }
    .pol-name { font-size: 10px; font-weight: 700; opacity: .6; text-transform: uppercase; letter-spacing: .5px; }
    .pol-val  { font-size: 20px; font-weight: 700; line-height: 1.1; }
    .pol-unit { font-size: 10px; opacity: .55; }
    .pol-bar-bg { background: ${dark ? '#333' : '#ddd'}; border-radius: 3px; height: 4px; margin-top: 5px; }
    .pol-bar    { height: 4px; border-radius: 3px; transition: width .5s; }
    .driver-badge {
      display: inline-block; font-size: 9px; font-weight: 700;
      padding: 1px 5px; border-radius: 4px; margin-top: 3px;
      background: currentColor;
    }
    .driver-badge span { color: #fff; mix-blend-mode: difference; }

    #msg { padding: 40px 20px; text-align: center; opacity: .6; font-size: 14px; }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'aq-root';
  root.innerHTML = `
    <div id="search-row">
      <input id="city-input" type="text" placeholder="Search city…" autocomplete="off"/>
      <button id="search-btn">Go</button>
    </div>
    <div id="aq-scroll">
      <div id="msg">Detecting your location…</div>
    </div>
  `;
  ctx.mount.appendChild(root);

  const msgEl   = root.querySelector('#msg');
  const scrollEl = root.querySelector('#aq-scroll');
  const input   = root.querySelector('#city-input');
  const btn     = root.querySelector('#search-btn');

  // ── EAQI bands ──────────────────────────────────────────────────────────────
  const BANDS = [
    { max: 20,  label: 'Good',        color: '#50c878', desc: 'Air quality is excellent. Enjoy outdoor activities freely.' },
    { max: 40,  label: 'Fair',        color: '#a8d700', desc: 'Air quality is acceptable. Sensitive individuals may notice mild effects.' },
    { max: 60,  label: 'Moderate',    color: '#ffd700', desc: 'Sensitive groups may experience health effects. General public is unlikely to be affected.' },
    { max: 80,  label: 'Poor',        color: '#ff6600', desc: 'Everyone may begin to experience health effects. Reduce prolonged outdoor exertion.' },
    { max: 100, label: 'Very Poor',   color: '#cc0000', desc: 'Health alert: everyone may experience serious health effects. Avoid outdoor activity.' },
    { max: 999, label: 'Extremely Poor', color: '#800000', desc: 'Health emergency. Everyone is likely to be affected. Stay indoors.' },
  ];

  function band(aqi) {
    return BANDS.find(b => aqi <= b.max) || BANDS[BANDS.length - 1];
  }

  // pollutant definitions (EAQI thresholds for relative bar scaling)
  const POLS = [
    { key: 'pm2_5',   label: 'PM2.5', unit: 'μg/m³', max: 75  },
    { key: 'pm10',    label: 'PM10',  unit: 'μg/m³', max: 150 },
    { key: 'ozone',   label: 'O₃',   unit: 'μg/m³', max: 180 },
    { key: 'nitrogen_dioxide', label: 'NO₂', unit: 'μg/m³', max: 200 },
    { key: 'sulphur_dioxide',  label: 'SO₂', unit: 'μg/m³', max: 500 },
    { key: 'carbon_monoxide',  label: 'CO',  unit: 'μg/m³', max: 15000 },
  ];

  // ── geocode via Open-Meteo ───────────────────────────────────────────────────
  async function geocodeCity(name) {
    const r = await ctx.data.http({
      url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=en`,
      cacheSeconds: 300,
    });
    const hit = r.data?.results?.[0];
    if (!hit) return null;
    return { lat: hit.latitude, lon: hit.longitude, name: `${hit.name}${hit.admin1 ? ', ' + hit.admin1 : ''}, ${hit.country}` };
  }

  // ── reverse-geocode via Nominatim ────────────────────────────────────────────
  async function reverseGeocode(lat, lon) {
    const r = await ctx.data.http({
      url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`,
      cacheSeconds: 3600,
      headers: { 'Accept-Language': 'en' },
    });
    const a = r.data?.address || {};
    return a.city || a.town || a.village || a.county || 'Your location';
  }

  // ── get browser geolocation ──────────────────────────────────────────────────
  function getBrowserLocation() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) { resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        pos => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
        ()  => resolve(null),
        { timeout: 6000 }
      );
    });
  }

  // ── fetch + render ───────────────────────────────────────────────────────────
  async function loadAQ(lat, lon, cityName) {
    msgEl.textContent = 'Loading air quality…';
    scrollEl.innerHTML = '<div id="msg">Loading air quality…</div>';

    const vars = [
      'european_aqi',
      'pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide', 'sulphur_dioxide', 'carbon_monoxide',
    ].join(',');

    const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&hourly=${vars}&timezone=auto&past_days=1`;

    let r;
    try {
      r = await ctx.data.http({ url, cacheSeconds: 300 });
    } catch (e) {
      scrollEl.innerHTML = `<div id="msg">Error: ${e.message}</div>`;
      return;
    }
    if (r.status !== 200) {
      scrollEl.innerHTML = `<div id="msg">API error ${r.status}: ${r.data?.reason || r.text}</div>`;
      return;
    }

    const h = r.data.hourly;
    const times = h.time; // local ISO strings

    // find the most recent non-null AQI index
    const now = new Date();
    let idx = times.length - 1;
    for (let i = times.length - 1; i >= 0; i--) {
      if (h.european_aqi[i] != null) { idx = i; break; }
    }

    const aqiNow = h.european_aqi[idx] ?? 0;
    const readingTime = times[idx]; // "2025-01-15T14:00"
    const readingDate = new Date(readingTime.replace('T', ' '));
    const b = band(aqiNow);

    // last-24h AQI for sparkline (up to idx, going back 24 points)
    const sparkStart = Math.max(0, idx - 23);
    const sparkTimes = times.slice(sparkStart, idx + 1);
    const sparkVals  = h.european_aqi.slice(sparkStart, idx + 1);

    // current pollutant values
    const polVals = {};
    POLS.forEach(p => {
      polVals[p.key] = h[p.key]?.[idx] ?? null;
    });

    // which pollutant drives the index?
    // use relative-to-max ratios
    let driverKey = null, driverRatio = -1;
    POLS.forEach(p => {
      if (polVals[p.key] != null) {
        const ratio = polVals[p.key] / p.max;
        if (ratio > driverRatio) { driverRatio = ratio; driverKey = p.key; }
      }
    });
    const driverPol = POLS.find(p => p.key === driverKey);

    // ── format timestamp ───────────────────────────────────────────────────────
    const fmtTime = readingDate.toLocaleString(undefined, {
      month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
    const ageMs = now - readingDate;
    const ageMins = Math.round(ageMs / 60000);
    const ageStr = ageMins < 60
      ? `${ageMins} min ago`
      : `${Math.round(ageMins / 60)} hr ago`;

    // ── scale pin position (0→100 maps to 0→100%) ─────────────────────────────
    const pinPct = Math.min(100, (aqiNow / 100) * 100);

    // ── build DOM ──────────────────────────────────────────────────────────────
    scrollEl.innerHTML = `
      <div id="hero">
        <div id="location-name">${cityName}</div>
        <div id="aqi-value" style="color:${b.color}">${aqiNow}</div>
        <div id="aqi-label" style="color:${b.color}">${b.label}</div>
        <div id="driver-line">${driverPol ? `Driven by <strong>${driverPol.label}</strong> (${polVals[driverPol.key]?.toFixed(1)} ${driverPol.unit})` : ''}</div>
        <div id="aqi-desc">${b.desc}</div>
        <div id="timestamp">Reading from ${fmtTime} &nbsp;·&nbsp; ${ageStr}</div>
      </div>

      <div id="spark-wrap">
        <canvas id="spark-canvas" height="60"></canvas>
        <div id="spark-labels">
          <span>${fmtHour(sparkTimes[0])}</span>
          <span>${fmtHour(sparkTimes[Math.floor(sparkTimes.length / 2)])}</span>
          <span>Now</span>
        </div>
      </div>

      <div id="scale-wrap">
        <div id="scale-bar"></div>
        <div id="scale-pin" style="left:${pinPct}%;background:${b.color}"></div>
        <div id="scale-ticks">
          <span>0</span><span>20</span><span>40</span><span>60</span><span>80</span><span>100+</span>
        </div>
      </div>

      <div id="pollutants">
        ${POLS.map(p => {
          const val = polVals[p.key];
          const pct = val != null ? Math.min(100, (val / p.max) * 100) : 0;
          const isDriver = p.key === driverKey;
          const col = dark ? '#555' : '#bbb';
          const barCol = isDriver ? b.color : (dark ? '#666' : '#aaa');
          return `
          <div class="pol-card${isDriver ? ' driver' : ''}" style="${isDriver ? `color:${b.color}` : ''}">
            <div class="pol-name">${p.label}</div>
            <div class="pol-val">${val != null ? val.toFixed(1) : '—'}</div>
            <div class="pol-unit">${p.unit}</div>
            <div class="pol-bar-bg"><div class="pol-bar" style="width:${pct}%;background:${barCol}"></div></div>
            ${isDriver ? `<div class="driver-badge"><span>DRIVER</span></div>` : ''}
          </div>`;
        }).join('')}
      </div>
    `;

    // ── draw sparkline ─────────────────────────────────────────────────────────
    const canvas = scrollEl.querySelector('#spark-canvas');
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.parentElement.clientWidth;
    const H = 60;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width  = W + 'px';
    canvas.style.height = H + 'px';
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    const vals = sparkVals.map(v => v ?? 0);
    const minV = 0;
    const maxV = Math.max(100, ...vals);
    const pad = { t: 6, r: 4, b: 4, l: 4 };
    const cw = W - pad.l - pad.r;
    const ch = H - pad.t - pad.b;

    const xOf = i => pad.l + (i / (vals.length - 1 || 1)) * cw;
    const yOf = v => pad.t + ch - ((v - minV) / (maxV - minV || 1)) * ch;

    // gradient fill
    const grad = g.createLinearGradient(0, pad.t, 0, pad.t + ch);
    grad.addColorStop(0, b.color + 'aa');
    grad.addColorStop(1, b.color + '11');

    g.beginPath();
    vals.forEach((v, i) => i === 0 ? g.moveTo(xOf(i), yOf(v)) : g.lineTo(xOf(i), yOf(v)));
    g.lineTo(xOf(vals.length - 1), yOf(0));
    g.lineTo(xOf(0), yOf(0));
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // line
    g.beginPath();
    vals.forEach((v, i) => i === 0 ? g.moveTo(xOf(i), yOf(v)) : g.lineTo(xOf(i), yOf(v)));
    g.strokeStyle = b.color;
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.stroke();

    // endpoint dot
    const lx = xOf(vals.length - 1), ly = yOf(vals[vals.length - 1]);
    g.beginPath();
    g.arc(lx, ly, 3.5, 0, Math.PI * 2);
    g.fillStyle = b.color;
    g.fill();
    g.strokeStyle = dark ? '#111' : '#fff';
    g.lineWidth = 1.5;
    g.stroke();
  }

  function fmtHour(iso) {
    if (!iso) return '';
    const d = new Date(iso.replace('T', ' '));
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  // ── search handler ───────────────────────────────────────────────────────────
  async function doSearch(nameOverride) {
    const query = nameOverride || input.value.trim();
    if (!query) return;
    input.value = query;
    scrollEl.innerHTML = '<div id="msg">Searching…</div>';
    const geo = await geocodeCity(query);
    if (!geo) {
      scrollEl.innerHTML = `<div id="msg">City not found: "${query}"</div>`;
      return;
    }
    ctx.setState({ city: geo.name, lat: geo.lat, lon: geo.lon });
    await loadAQ(geo.lat, geo.lon, geo.name);
  }

  btn.addEventListener('click', () => doSearch());
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

  // ── initial load ─────────────────────────────────────────────────────────────
  const saved = ctx.state;

  if (saved.lat && saved.lon && saved.city) {
    // restore saved city
    input.value = saved.city;
    await loadAQ(saved.lat, saved.lon, saved.city);
  } else {
    // try geolocation first
    const pos = await getBrowserLocation();
    if (pos) {
      const cityName = await reverseGeocode(pos.lat, pos.lon);
      input.value = cityName;
      ctx.setState({ city: cityName, lat: pos.lat, lon: pos.lon });
      await loadAQ(pos.lat, pos.lon, cityName);
    } else {
      // fallback to London
      const fallback = await geocodeCity('London');
      if (fallback) {
        input.value = fallback.name;
        ctx.setState({ city: fallback.name, lat: fallback.lat, lon: fallback.lon });
        await loadAQ(fallback.lat, fallback.lon, fallback.name);
      } else {
        scrollEl.innerHTML = '<div id="msg">Could not load air quality data. Try searching for a city.</div>';
      }
    }
  }
}
