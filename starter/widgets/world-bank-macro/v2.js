export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Indicator list ──────────────────────────────────────────────────────────
  const INDICATORS = [
    { code: 'NY.GDP.PCAP.CD',        label: 'GDP per capita',       unit: 'USD',        fmt: 'currency' },
    { code: 'FP.CPI.TOTL.ZG',        label: 'Inflation',            unit: '% per year', fmt: 'percent'  },
    { code: 'SL.UEM.TOTL.ZS',        label: 'Unemployment',         unit: '% of labor', fmt: 'percent'  },
    { code: 'SP.DYN.LE00.IN',        label: 'Life expectancy',      unit: 'years',      fmt: 'years'    },
    { code: 'SP.POP.TOTL',           label: 'Population',           unit: 'people',     fmt: 'count'    },
    { code: 'EN.GHG.CO2.PC.CE.AR5', label: 'CO₂ per capita',       unit: 't CO₂e/cap', fmt: 'co2'      },
  ];

  // ── Country list (popular subset + World Bank full list for search) ─────────
  const POPULAR = [
    { code: 'ESP', name: 'Spain' },
    { code: 'USA', name: 'United States' },
    { code: 'GBR', name: 'United Kingdom' },
    { code: 'DEU', name: 'Germany' },
    { code: 'FRA', name: 'France' },
    { code: 'CHN', name: 'China' },
    { code: 'JPN', name: 'Japan' },
    { code: 'IND', name: 'India' },
    { code: 'BRA', name: 'Brazil' },
    { code: 'CAN', name: 'Canada' },
    { code: 'AUS', name: 'Australia' },
    { code: 'MEX', name: 'Mexico' },
    { code: 'KOR', name: 'South Korea' },
    { code: 'ITA', name: 'Italy' },
    { code: 'NLD', name: 'Netherlands' },
    { code: 'SWE', name: 'Sweden' },
    { code: 'NOR', name: 'Norway' },
    { code: 'ZAF', name: 'South Africa' },
    { code: 'NGA', name: 'Nigeria' },
    { code: 'ARG', name: 'Argentina' },
  ];

  // ── Restore state ───────────────────────────────────────────────────────────
  let selCountry  = ctx.state.country  || 'ESP';
  let selInd      = ctx.state.indicator || 'NY.GDP.PCAP.CD';
  let countries   = POPULAR; // start with popular, load full list async

  // ── Mount skeleton ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;box-sizing:border-box;padding:12px 14px;gap:10px;`;

  // ── Controls row ────────────────────────────────────────────────────────────
  const ctrlRow = document.createElement('div');
  ctrlRow.style.cssText = `display:flex;gap:10px;align-items:center;flex-wrap:wrap;`;

  const selStyle = `background:${dark?'#1e2230':'#f3f4f6'};color:${colors.text};border:1px solid ${dark?'#333':'#d1d5db'};border-radius:8px;padding:6px 10px;font-size:13px;cursor:pointer;flex:1;min-width:140px;max-width:240px;`;

  const countrySelect = document.createElement('select');
  countrySelect.style.cssText = selStyle;

  const indSelect = document.createElement('select');
  indSelect.style.cssText = selStyle;

  INDICATORS.forEach(ind => {
    const o = document.createElement('option');
    o.value = ind.code; o.textContent = ind.label;
    if (ind.code === selInd) o.selected = true;
    indSelect.appendChild(o);
  });

  ctrlRow.appendChild(countrySelect);
  ctrlRow.appendChild(indSelect);

  // ── Chart area ──────────────────────────────────────────────────────────────
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;min-height:0;position:relative;`;

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `width:100%;height:100%;display:block;`;
  chartWrap.appendChild(canvas);

  // ── Status label ────────────────────────────────────────────────────────────
  const status = document.createElement('div');
  status.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;color:${colors.text};opacity:0.6;pointer-events:none;`;
  status.textContent = 'Loading…';
  chartWrap.appendChild(status);

  ctx.mount.appendChild(ctrlRow);
  ctx.mount.appendChild(chartWrap);

  // ── Format helpers ──────────────────────────────────────────────────────────
  function formatValue(v, fmt) {
    if (v == null) return '–';
    switch (fmt) {
      case 'currency': {
        if (Math.abs(v) >= 1e12) return '$' + (v/1e12).toFixed(2) + 'T';
        if (Math.abs(v) >= 1e9)  return '$' + (v/1e9).toFixed(2) + 'B';
        if (Math.abs(v) >= 1e6)  return '$' + (v/1e6).toFixed(2) + 'M';
        return '$' + v.toLocaleString(undefined, { maximumFractionDigits: 0 });
      }
      case 'percent': return v.toFixed(2) + '%';
      case 'years':   return v.toFixed(1) + ' yrs';
      case 'count': {
        if (Math.abs(v) >= 1e9) return (v/1e9).toFixed(2) + 'B';
        if (Math.abs(v) >= 1e6) return (v/1e6).toFixed(2) + 'M';
        if (Math.abs(v) >= 1e3) return (v/1e3).toFixed(1) + 'K';
        return v.toLocaleString();
      }
      case 'co2': return v.toFixed(2) + ' t';
      default: return v.toString();
    }
  }

  function yAxisLabel(v, fmt) {
    switch (fmt) {
      case 'currency': {
        if (Math.abs(v) >= 1e12) return '$' + (v/1e12).toFixed(0) + 'T';
        if (Math.abs(v) >= 1e9)  return '$' + (v/1e9).toFixed(0) + 'B';
        if (Math.abs(v) >= 1e6)  return '$' + (v/1e6).toFixed(0) + 'M';
        return '$' + v.toLocaleString();
      }
      case 'percent': return v.toFixed(0) + '%';
      case 'years':   return v.toFixed(0);
      case 'count': {
        if (Math.abs(v) >= 1e9) return (v/1e9).toFixed(1) + 'B';
        if (Math.abs(v) >= 1e6) return (v/1e6).toFixed(1) + 'M';
        if (Math.abs(v) >= 1e3) return (v/1e3).toFixed(0) + 'K';
        return v.toFixed(0);
      }
      case 'co2': return v.toFixed(1);
      default: return v.toString();
    }
  }

  // ── Chart state ─────────────────────────────────────────────────────────────
  let chartData = null; // { years, values, fmt, label, unit, countryName }
  let tooltip = null;   // { x, y, year, value }
  let hoverIdx = -1;

  // ── Draw ────────────────────────────────────────────────────────────────────
  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.offsetWidth, H = canvas.offsetHeight;
    if (W === 0 || H === 0) return;
    if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
      canvas.width = W * dpr; canvas.height = H * dpr;
    }
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);

    if (!chartData) return;
    const { years, values, fmt, label, unit, countryName } = chartData;
    if (!years.length) return;

    const PAD = { top: 24, right: 24, bottom: 44, left: 64 };
    const cw = W - PAD.left - PAD.right;
    const ch = H - PAD.top  - PAD.bottom;

    const minV = Math.min(...values);
    const maxV = Math.max(...values);
    const range = maxV - minV || 1;
    const vPad  = range * 0.1;
    const lo = minV - vPad, hi = maxV + vPad;

    const xOf = i => PAD.left + (i / (years.length - 1)) * cw;
    const yOf = v => PAD.top + (1 - (v - lo) / (hi - lo)) * ch;

    // Grid lines
    const ticks = 5;
    g.strokeStyle = colors.grid; g.lineWidth = 1;
    for (let i = 0; i <= ticks; i++) {
      const v = lo + (hi - lo) * (i / ticks);
      const y = yOf(v);
      g.beginPath(); g.moveTo(PAD.left, y); g.lineTo(PAD.left + cw, y); g.stroke();
      g.fillStyle = colors.text; g.globalAlpha = 0.55;
      g.font = `11px system-ui,sans-serif`; g.textAlign = 'right';
      g.fillText(yAxisLabel(v, fmt), PAD.left - 6, y + 4);
      g.globalAlpha = 1;
    }

    // X axis labels — pick ~6 evenly spaced years
    const step = Math.max(1, Math.floor(years.length / 6));
    g.fillStyle = colors.text; g.globalAlpha = 0.55;
    g.font = `11px system-ui,sans-serif`; g.textAlign = 'center';
    years.forEach((yr, i) => {
      if (i % step === 0 || i === years.length - 1) {
        g.fillText(yr, xOf(i), H - PAD.bottom + 16);
      }
    });
    g.globalAlpha = 1;

    // Filled area
    const accent = colors.accent;
    const grad = g.createLinearGradient(0, PAD.top, 0, PAD.top + ch);
    grad.addColorStop(0, accent + 'aa');
    grad.addColorStop(1, accent + '11');
    g.beginPath();
    g.moveTo(xOf(0), yOf(values[0]));
    values.forEach((v, i) => { if (i > 0) g.lineTo(xOf(i), yOf(v)); });
    g.lineTo(xOf(values.length - 1), PAD.top + ch);
    g.lineTo(xOf(0), PAD.top + ch);
    g.closePath();
    g.fillStyle = grad; g.fill();

    // Line
    g.beginPath();
    g.moveTo(xOf(0), yOf(values[0]));
    values.forEach((v, i) => { if (i > 0) g.lineTo(xOf(i), yOf(v)); });
    g.strokeStyle = accent; g.lineWidth = 2.5; g.lineJoin = 'round';
    g.stroke();

    // Hover dot + tooltip
    if (hoverIdx >= 0 && hoverIdx < values.length) {
      const hx = xOf(hoverIdx), hy = yOf(values[hoverIdx]);
      g.beginPath(); g.arc(hx, hy, 5, 0, Math.PI*2);
      g.fillStyle = accent; g.fill();
      g.strokeStyle = colors.background; g.lineWidth = 2; g.stroke();

      // Tooltip box
      const tt = `${years[hoverIdx]}: ${formatValue(values[hoverIdx], fmt)}`;
      g.font = `bold 12px system-ui,sans-serif`;
      const tw = g.measureText(tt).width + 20;
      const th = 28;
      let tx = hx - tw / 2, ty = hy - th - 12;
      tx = Math.max(PAD.left, Math.min(W - PAD.right - tw, tx));
      ty = ty < PAD.top ? hy + 12 : ty;
      const r = 6;
      g.beginPath();
      g.moveTo(tx+r, ty); g.lineTo(tx+tw-r, ty);
      g.quadraticCurveTo(tx+tw, ty, tx+tw, ty+r);
      g.lineTo(tx+tw, ty+th-r);
      g.quadraticCurveTo(tx+tw, ty+th, tx+tw-r, ty+th);
      g.lineTo(tx+r, ty+th); g.quadraticCurveTo(tx, ty+th, tx, ty+th-r);
      g.lineTo(tx, ty+r); g.quadraticCurveTo(tx, ty, tx+r, ty);
      g.closePath();
      g.fillStyle = dark ? '#1e2230' : '#fff';
      g.shadowColor = 'rgba(0,0,0,0.18)'; g.shadowBlur = 8; g.fill();
      g.shadowBlur = 0;
      g.strokeStyle = accent + '66'; g.lineWidth = 1; g.stroke();
      g.fillStyle = colors.text; g.textAlign = 'center';
      g.fillText(tt, tx + tw/2, ty + th/2 + 4);
    }

    // Title
    g.font = `bold 13px system-ui,sans-serif`;
    g.fillStyle = colors.text; g.textAlign = 'left'; g.globalAlpha = 0.85;
    g.fillText(`${countryName} · ${label} (${unit})`, PAD.left, 16);
    g.globalAlpha = 1;
  }

  // ── Mouse hover ─────────────────────────────────────────────────────────────
  canvas.addEventListener('mousemove', e => {
    if (!chartData || !chartData.years.length) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const W = canvas.offsetWidth;
    const PAD_LEFT = 64, PAD_RIGHT = 24;
    const cw = W - PAD_LEFT - PAD_RIGHT;
    const n = chartData.years.length;
    const frac = (mx - PAD_LEFT) / cw;
    const idx = Math.round(frac * (n - 1));
    hoverIdx = Math.max(0, Math.min(n - 1, idx));
    draw();
  });
  canvas.addEventListener('mouseleave', () => { hoverIdx = -1; draw(); });

  // ── ResizeObserver ──────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => draw());
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── Theme change ─────────────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange(() => draw());
  ctx.onCleanup(offTheme);

  // ── Fetch data ──────────────────────────────────────────────────────────────
  async function loadChart() {
    status.textContent = 'Loading…';
    status.style.display = 'flex';
    chartData = null;
    draw();

    const ind = INDICATORS.find(i => i.code === selInd) || INDICATORS[0];
    const url = `https://api.worldbank.org/v2/country/${selCountry}/indicator/${ind.code}?format=json&per_page=100&date=1990:2024`;

    const res = await ctx.data.http({ url, cacheSeconds: 300 });
    if (res.status !== 200) {
      status.textContent = `Error ${res.status}: ${res.text?.slice(0,100) || 'fetch failed'}`;
      return;
    }
    const raw = res.data;
    if (!Array.isArray(raw) || !Array.isArray(raw[1])) {
      status.textContent = 'No data available for this selection.';
      return;
    }
    const rows = raw[1].filter(r => r.value != null).reverse();
    if (!rows.length) {
      status.textContent = 'No data available for this selection.';
      return;
    }
    const countryName = rows[0]?.country?.value || selCountry;
    chartData = {
      years: rows.map(r => r.date),
      values: rows.map(r => r.value),
      fmt: ind.fmt,
      label: ind.label,
      unit: ind.unit,
      countryName,
    };
    status.style.display = 'none';
    draw();
  }

  // ── Populate country dropdown ────────────────────────────────────────────────
  function populateCountries(list) {
    countrySelect.innerHTML = '';
    list.forEach(c => {
      const o = document.createElement('option');
      o.value = c.code; o.textContent = c.name;
      if (c.code === selCountry) o.selected = true;
      countrySelect.appendChild(o);
    });
  }

  populateCountries(countries);

  // Fetch full country list async
  (async () => {
    const res = await ctx.data.http({ url: 'https://api.worldbank.org/v2/country?format=json&per_page=300', cacheSeconds: 3600 });
    if (res.status === 200 && Array.isArray(res.data?.[1])) {
      const full = res.data[1]
        .filter(c => c.region?.value !== 'Aggregates' && c.name)
        .map(c => ({ code: c.id, name: c.name }))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (full.length) {
        countries = full;
        populateCountries(full);
      }
    }
  })();

  // ── Event listeners ──────────────────────────────────────────────────────────
  countrySelect.addEventListener('change', () => {
    selCountry = countrySelect.value;
    ctx.setState({ country: selCountry, indicator: selInd });
    loadChart();
  });
  indSelect.addEventListener('change', () => {
    selInd = indSelect.value;
    ctx.setState({ country: selCountry, indicator: selInd });
    loadChart();
  });

  // ── Initial load ─────────────────────────────────────────────────────────────
  loadChart();
}
