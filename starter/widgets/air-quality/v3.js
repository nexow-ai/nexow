export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const c = colors;

  // ── helpers ──────────────────────────────────────────────────────────────
  const BANDS = [
    { max: 20,  label: 'Good',          desc: 'Air quality is satisfactory. Enjoy your outdoor activities.',                  color: '#50c878' },
    { max: 40,  label: 'Fair',          desc: 'Air quality is acceptable. Sensitive people may feel mild effects.',            color: '#a8d050' },
    { max: 60,  label: 'Moderate',      desc: 'Sensitive individuals may experience symptoms. Limit prolonged exertion.',      color: '#ffd700' },
    { max: 80,  label: 'Poor',          desc: 'Everyone may begin to experience health effects. Reduce time outdoors.',        color: '#ff8c00' },
    { max: 100, label: 'Very Poor',     desc: 'Health warnings. Everyone should reduce outdoor exertion significantly.',       color: '#e63946' },
    { max: Infinity, label: 'Extremely Poor', desc: 'Health alert: everyone may experience serious health effects. Stay indoors.', color: '#7b2d8b' },
  ];
  const getBand = v => BANDS.find(b => v <= b.max) ?? BANDS[BANDS.length - 1];

  const POLLUTANTS = [
    { key: 'pm2_5',           label: 'PM₂.₅',  unit: 'μg/m³', eaqi: v => v<=10?0:v<=20?20:v<=25?40:v<=50?60:v<=75?80:v<=800?100:100 },
    { key: 'pm10',            label: 'PM₁₀',   unit: 'μg/m³', eaqi: v => v<=20?0:v<=40?20:v<=50?40:v<=100?60:v<=150?80:v<=1200?100:100 },
    { key: 'ozone',           label: 'O₃',      unit: 'μg/m³', eaqi: v => v<=50?0:v<=100?20:v<=130?40:v<=240?60:v<=380?80:v<=800?100:100 },
    { key: 'nitrogen_dioxide',label: 'NO₂',     unit: 'μg/m³', eaqi: v => v<=40?0:v<=90?20:v<=120?40:v<=230?60:v<=340?80:v<=1000?100:100 },
    { key: 'sulphur_dioxide', label: 'SO₂',     unit: 'μg/m³', eaqi: v => v<=100?0:v<=200?20:v<=350?40:v<=500?60:v<=750?80:v<=1250?100:100 },
    { key: 'carbon_monoxide', label: 'CO',      unit: 'μg/m³', eaqi: v => v<=4400?0:v<=9400?20:v<=12400?40:v<=15400?60:v<=30000?80:v<=50000?100:100 },
  ];

  const fmtTime = iso => {
    const d = new Date(iso);
    return d.toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
  };

  // ── state ─────────────────────────────────────────────────────────────────
  let savedCity = ctx.state.city || null; // { name, country, lat, lng }

  // ── DOM scaffold ─────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${c.background};color:${c.text};overflow:auto;height:100%;box-sizing:border-box;`;

  const root = document.createElement('div');
  root.style.cssText = `max-width:520px;margin:0 auto;padding:14px;`;
  ctx.mount.appendChild(root);

  // SEARCH BAR
  const searchRow = document.createElement('div');
  searchRow.style.cssText = `display:flex;gap:8px;margin-bottom:14px;align-items:center;`;

  const input = document.createElement('input');
  input.placeholder = 'Search city…';
  input.value = savedCity?.name ? `${savedCity.name}, ${savedCity.country}` : '';
  input.style.cssText = `flex:1;padding:7px 11px;border-radius:8px;border:1px solid ${dark?'#444':'#ccc'};background:${dark?'#1e1e1e':'#f9f9f9'};color:${c.text};font-size:14px;outline:none;`;

  const searchBtn = document.createElement('button');
  searchBtn.textContent = '🔍';
  searchBtn.style.cssText = `padding:7px 12px;border-radius:8px;border:none;background:${c.accent};color:#fff;cursor:pointer;font-size:15px;`;

  const locBtn = document.createElement('button');
  locBtn.textContent = '📍';
  locBtn.title = 'Use my location';
  locBtn.style.cssText = `padding:7px 12px;border-radius:8px;border:none;background:${dark?'#333':'#eee'};color:${c.text};cursor:pointer;font-size:15px;`;

  const suggestions = document.createElement('div');
  suggestions.style.cssText = `position:absolute;z-index:99;background:${dark?'#222':'#fff'};border:1px solid ${dark?'#444':'#ddd'};border-radius:8px;width:calc(100% - 30px);max-width:430px;box-shadow:0 4px 12px rgba(0,0,0,.2);display:none;`;

  const searchWrap = document.createElement('div');
  searchWrap.style.cssText = `position:relative;flex:1;`;
  searchWrap.appendChild(input);
  searchWrap.appendChild(suggestions);
  searchRow.appendChild(searchWrap);
  searchRow.appendChild(searchBtn);
  searchRow.appendChild(locBtn);
  root.appendChild(searchRow);

  // MAIN CONTENT AREA
  const content = document.createElement('div');
  root.appendChild(content);

  // ── render content ────────────────────────────────────────────────────────
  async function loadCity(city) {
    savedCity = city;
    ctx.setState({ city });
    input.value = `${city.name}, ${city.country}`;
    suggestions.style.display = 'none';
    await fetchAndRender(city.lat, city.lng, city.name);
  }

  async function fetchAndRender(lat, lng, cityName) {
    content.innerHTML = `<div style="text-align:center;padding:40px;color:${c.text};opacity:.6;">Loading air quality…</div>`;

    const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lng}&hourly=pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide,european_aqi&timezone=auto&past_days=1&forecast_days=1&cacheSeconds=300`;
    const res = await ctx.data.http({ url, cacheSeconds: 300 });

    if (res.status !== 200) {
      content.innerHTML = `<div style="padding:20px;color:#e63946;">Error ${res.status}: ${res.text?.slice(0,120)}</div>`;
      return;
    }

    const d = res.data;
    if (d?.error) {
      content.innerHTML = `<div style="padding:20px;color:#e63946;">${d.reason}</div>`;
      return;
    }

    const times   = d.hourly.time;
    const aqiArr  = d.hourly.european_aqi;
    const now     = new Date();
    const localStr = now.toISOString().slice(0,13);  // "2026-08-09T10"

    // find closest hour index (find index whose time <= now, last such)
    let idx = 0;
    for (let i = 0; i < times.length; i++) {
      if (times[i].slice(0,13) <= localStr) idx = i;
      else break;
    }

    const currentAqi  = aqiArr[idx] ?? 0;
    const readingTime = times[idx];  // local ISO string from API
    const band        = getBand(currentAqi);

    // 24-hour window ending at idx
    const windowStart = Math.max(0, idx - 23);
    const sparkTimes  = times.slice(windowStart, idx + 1);
    const sparkVals   = aqiArr.slice(windowStart, idx + 1);

    // dominant pollutant
    let dominantP = null, dominantScore = -1;
    const currentPollutants = POLLUTANTS.map(p => {
      const val  = d.hourly[p.key]?.[idx] ?? 0;
      const score = p.eaqi(val);
      if (score > dominantScore) { dominantScore = score; dominantP = p; }
      return { ...p, val, score };
    });

    // ── build UI ──────────────────────────────────────────────────────────
    content.innerHTML = '';

    // City + timestamp header
    const header = document.createElement('div');
    header.style.cssText = `display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px;flex-wrap:wrap;gap:4px;`;
    header.innerHTML = `
      <span style="font-size:16px;font-weight:700;">${cityName}</span>
      <span style="font-size:11px;opacity:.6;white-space:nowrap;">
        📅 Reading taken ${fmtTime(readingTime)}
      </span>`;
    content.appendChild(header);

    // Staleness warning if > 2h behind
    const ageHours = (now - new Date(readingTime)) / 3600000;
    if (ageHours > 2) {
      const warn = document.createElement('div');
      warn.style.cssText = `font-size:11px;padding:4px 8px;border-radius:6px;background:#ff8c0022;color:#ff8c00;margin-bottom:8px;`;
      warn.textContent = `⚠ Data is ${Math.round(ageHours)}h old — may not reflect current conditions`;
      content.appendChild(warn);
    }

    // Big AQI number + band label
    const aqiBlock = document.createElement('div');
    aqiBlock.style.cssText = `border-radius:14px;padding:16px 20px 10px;background:${band.color}22;border:2px solid ${band.color};margin-bottom:10px;`;

    // number + label row
    const numRow = document.createElement('div');
    numRow.style.cssText = `display:flex;align-items:center;gap:16px;`;
    numRow.innerHTML = `
      <div style="font-size:72px;font-weight:800;color:${band.color};line-height:1;">${currentAqi}</div>
      <div>
        <div style="font-size:22px;font-weight:700;color:${band.color};">${band.label}</div>
        <div style="font-size:12px;opacity:.8;margin-top:3px;max-width:220px;line-height:1.4;">${band.desc}</div>
      </div>`;
    aqiBlock.appendChild(numRow);

    // Dominant pollutant line
    if (dominantP) {
      const drv = document.createElement('div');
      drv.style.cssText = `font-size:12px;margin-top:8px;opacity:.85;`;
      drv.innerHTML = `Driven by <strong>${dominantP.label}</strong> (${dominantP.val.toFixed(1)} ${dominantP.unit}, EAQI ${dominantScore})`;
      aqiBlock.appendChild(drv);
    }

    // Sparkline
    const sparkCanvas = document.createElement('canvas');
    const sparkH = 52;
    sparkCanvas.style.cssText = `display:block;width:100%;height:${sparkH}px;margin-top:10px;`;
    aqiBlock.appendChild(sparkCanvas);
    content.appendChild(aqiBlock);

    // draw sparkline (after append so offsetWidth is real)
    requestAnimationFrame(() => {
      const W = sparkCanvas.parentElement?.clientWidth - 40 || 300;
      sparkCanvas.width  = W * devicePixelRatio;
      sparkCanvas.height = sparkH * devicePixelRatio;
      sparkCanvas.style.width  = W + 'px';
      sparkCanvas.style.height = sparkH + 'px';

      const g = sparkCanvas.getContext('2d');
      g.scale(devicePixelRatio, devicePixelRatio);

      const PAD_T = 6, PAD_B = 18, PAD_X = 4;
      const chartW = W - PAD_X * 2;
      const chartH = sparkH - PAD_T - PAD_B;

      const minV = 0;
      const maxV = Math.max(...sparkVals, 50);
      const xOf  = i => PAD_X + (i / (sparkVals.length - 1 || 1)) * chartW;
      const yOf  = v => PAD_T + chartH - ((v - minV) / (maxV - minV)) * chartH;

      // filled area
      g.beginPath();
      g.moveTo(xOf(0), yOf(sparkVals[0]));
      for (let i = 1; i < sparkVals.length; i++) g.lineTo(xOf(i), yOf(sparkVals[i]));
      g.lineTo(xOf(sparkVals.length - 1), sparkH - PAD_B);
      g.lineTo(xOf(0), sparkH - PAD_B);
      g.closePath();
      const grad = g.createLinearGradient(0, PAD_T, 0, sparkH - PAD_B);
      grad.addColorStop(0, band.color + '88');
      grad.addColorStop(1, band.color + '11');
      g.fillStyle = grad;
      g.fill();

      // line
      g.beginPath();
      g.moveTo(xOf(0), yOf(sparkVals[0]));
      for (let i = 1; i < sparkVals.length; i++) g.lineTo(xOf(i), yOf(sparkVals[i]));
      g.strokeStyle = band.color;
      g.lineWidth = 2;
      g.stroke();

      // current dot
      const last = sparkVals.length - 1;
      g.beginPath();
      g.arc(xOf(last), yOf(sparkVals[last]), 4, 0, Math.PI * 2);
      g.fillStyle = band.color;
      g.fill();

      // hour labels
      g.fillStyle = dark ? 'rgba(255,255,255,.45)' : 'rgba(0,0,0,.45)';
      g.font = `10px system-ui`;
      g.textAlign = 'left';
      const labelIdx = [0, Math.floor(sparkVals.length / 2), sparkVals.length - 1];
      labelIdx.forEach((li, pos) => {
        const label = sparkTimes[li]?.slice(11,16) ?? '';
        const x = xOf(li);
        g.textAlign = pos === 0 ? 'left' : pos === 2 ? 'right' : 'center';
        g.fillText(label, x, sparkH - 3);
      });
    });

    // Colour scale bar
    const scaleWrap = document.createElement('div');
    scaleWrap.style.cssText = `margin-bottom:14px;`;
    const barGrad = document.createElement('div');
    barGrad.style.cssText = `height:10px;border-radius:5px;background:linear-gradient(to right,#50c878,#a8d050,#ffd700,#ff8c00,#e63946,#7b2d8b);position:relative;margin-bottom:4px;`;

    // marker
    const clampedPct = Math.min(Math.max(currentAqi / 120 * 100, 2), 98);
    const marker = document.createElement('div');
    marker.style.cssText = `position:absolute;top:-3px;left:${clampedPct}%;transform:translateX(-50%);width:4px;height:16px;border-radius:2px;background:${c.text};box-shadow:0 0 0 2px ${c.background};`;
    barGrad.appendChild(marker);
    scaleWrap.appendChild(barGrad);

    const scaleLabels = document.createElement('div');
    scaleLabels.style.cssText = `display:flex;justify-content:space-between;font-size:9px;opacity:.5;`;
    scaleLabels.innerHTML = BANDS.map(b => `<span>${b.label.split(' ')[0]}</span>`).join('');
    scaleWrap.appendChild(scaleLabels);
    content.appendChild(scaleWrap);

    // Pollutant grid
    const grid = document.createElement('div');
    grid.style.cssText = `display:grid;grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:9px;`;

    currentPollutants.forEach(p => {
      const isDriving = p.key === dominantP?.key;
      const pBand = getBand(p.score);
      const card  = document.createElement('div');
      card.style.cssText = `border-radius:10px;padding:10px 12px;background:${dark?'#1a1a1a':'#f4f4f4'};border:1px solid ${isDriving ? pBand.color : dark?'#2a2a2a':'#e8e8e8'};position:relative;${isDriving?'box-shadow:0 0 0 2px '+pBand.color+'55;':''}`;

      if (isDriving) {
        const badge = document.createElement('div');
        badge.textContent = 'DRIVER';
        badge.style.cssText = `position:absolute;top:7px;right:8px;font-size:9px;font-weight:700;color:${pBand.color};letter-spacing:.05em;`;
        card.appendChild(badge);
      }

      const pBar = Math.min((p.val / (p.key === 'carbon_monoxide' ? 30000 : p.key === 'ozone' ? 300 : 150)) * 100, 100);

      card.innerHTML += `
        <div style="font-size:12px;font-weight:600;opacity:.7;margin-bottom:2px;">${p.label}</div>
        <div style="font-size:20px;font-weight:800;color:${pBand.color};">${p.val.toFixed(p.key==='carbon_monoxide'?0:1)}</div>
        <div style="font-size:10px;opacity:.5;margin-bottom:6px;">${p.unit}</div>
        <div style="height:4px;border-radius:2px;background:${dark?'#333':'#ddd'};">
          <div style="height:4px;border-radius:2px;width:${pBar}%;background:${pBand.color};transition:width .4s;"></div>
        </div>`;

      grid.appendChild(card);
    });

    content.appendChild(grid);
  }

  // ── search logic ─────────────────────────────────────────────────────────
  async function doSearch(q) {
    if (!q.trim()) return;
    suggestions.style.display = 'none';
    const res = await ctx.data.http({ url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en`, cacheSeconds: 120 });
    const results = res.data?.results;
    if (!results?.length) {
      suggestions.innerHTML = `<div style="padding:10px;opacity:.6;font-size:13px;">No results found</div>`;
      suggestions.style.display = 'block';
      return;
    }
    suggestions.innerHTML = '';
    results.forEach(r => {
      const item = document.createElement('div');
      item.textContent = `${r.name}${r.admin1 ? ', ' + r.admin1 : ''}, ${r.country}`;
      item.style.cssText = `padding:9px 12px;cursor:pointer;font-size:13px;border-bottom:1px solid ${dark?'#333':'#eee'};`;
      item.addEventListener('mouseenter', () => item.style.background = dark?'#2a2a2a':'#f0f0f0');
      item.addEventListener('mouseleave', () => item.style.background = '');
      item.addEventListener('click', () => {
        loadCity({ name: r.name, country: r.country, lat: r.latitude, lng: r.longitude });
      });
      suggestions.appendChild(item);
    });
    suggestions.style.display = 'block';
  }

  searchBtn.addEventListener('click', () => doSearch(input.value));
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(input.value); });
  document.addEventListener('click', e => { if (!searchWrap.contains(e.target)) suggestions.style.display = 'none'; }, true);

  // GPS button
  locBtn.addEventListener('click', () => {
    content.innerHTML = `<div style="text-align:center;padding:30px;opacity:.6;">Getting your location…</div>`;
    navigator.geolocation.getCurrentPosition(async pos => {
      const { latitude: lat, longitude: lng } = pos.coords;
      const rev = await ctx.data.http({ url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`, cacheSeconds: 3600 });
      const addr = rev.data?.address;
      const cityName = addr?.city || addr?.town || addr?.village || addr?.county || 'My Location';
      const country  = addr?.country_code?.toUpperCase() || '';
      loadCity({ name: cityName, country, lat, lng });
    }, err => {
      content.innerHTML = `<div style="padding:20px;color:#e63946;">Location denied: ${err.message}</div>`;
    });
  });

  // ── initial load ─────────────────────────────────────────────────────────
  if (savedCity) {
    await fetchAndRender(savedCity.lat, savedCity.lng, savedCity.name);
  } else {
    content.innerHTML = `<div style="text-align:center;padding:40px;opacity:.5;font-size:14px;">
      📍 Enter a city above or click the location button to see air quality
    </div>`;
    // auto-geolocate silently on first load
    navigator.geolocation.getCurrentPosition(async pos => {
      const { latitude: lat, longitude: lng } = pos.coords;
      const rev = await ctx.data.http({ url: `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`, cacheSeconds: 3600 });
      const addr = rev.data?.address;
      const cityName = addr?.city || addr?.town || addr?.village || addr?.county || 'My Location';
      const country  = addr?.country_code?.toUpperCase() || '';
      loadCity({ name: cityName, country, lat, lng });
    }, () => {});
  }
}
