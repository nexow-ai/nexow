export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    display: flex;
    flex-direction: column;
    height: 100%;
    box-sizing: border-box;
    padding: 16px;
    gap: 12px;
  `;

  // --- Controls row ---
  const controls = document.createElement('div');
  controls.style.cssText = `display:flex; gap:10px; align-items:center; flex-wrap:wrap;`;

  const selectStyle = `
    background: ${dark ? '#2a2a3a' : '#f0f0f5'};
    color: ${colors.text};
    border: 1px solid ${colors.grid};
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 13px;
    cursor: pointer;
  `;

  const countrySelect = document.createElement('select');
  countrySelect.style.cssText = selectStyle + 'min-width:160px;';

  const indicators = [
    { code: 'NY.GDP.PCAP.CD',    label: 'GDP per capita (USD)' },
    { code: 'NY.GDP.MKTP.CD',    label: 'GDP total (USD)' },
    { code: 'NY.GDP.MKTP.KD.ZG', label: 'GDP growth (% annual)' },
    { code: 'SP.POP.TOTL',       label: 'Population' },
    { code: 'FP.CPI.TOTL.ZG',   label: 'Inflation (%)' },
    { code: 'SL.UEM.TOTL.ZS',   label: 'Unemployment (%)' },
    { code: 'SP.DYN.LE00.IN',   label: 'Life expectancy (years)' },
    { code: 'IT.NET.USER.ZS',   label: 'Internet users (%)' },
  ];

  const indicatorSelect = document.createElement('select');
  indicatorSelect.style.cssText = selectStyle + 'min-width:200px;';
  indicators.forEach(ind => {
    const opt = document.createElement('option');
    opt.value = ind.code;
    opt.textContent = ind.label;
    indicatorSelect.appendChild(opt);
  });

  const fromInput = document.createElement('input');
  fromInput.type = 'number';
  fromInput.min = 1960; fromInput.max = 2024;
  fromInput.style.cssText = selectStyle + 'width:72px;';

  const toInput = document.createElement('input');
  toInput.type = 'number';
  toInput.min = 1960; toInput.max = 2024;
  toInput.style.cssText = selectStyle + 'width:72px;';

  const rangeLabel = document.createElement('span');
  rangeLabel.textContent = '–';
  rangeLabel.style.cssText = `color:${colors.text}; opacity:0.6;`;

  controls.append(countrySelect, indicatorSelect, fromInput, rangeLabel, toInput);
  ctx.mount.appendChild(controls);

  // --- Status bar ---
  const statusEl = document.createElement('div');
  statusEl.style.cssText = `font-size:13px; color:${colors.text}; opacity:0.7; min-height:18px;`;
  statusEl.textContent = 'Loading…';
  ctx.mount.appendChild(statusEl);

  // --- Chart area ---
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1; min-height:0; position:relative;`;
  ctx.mount.appendChild(chartWrap);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;';
  chartWrap.appendChild(canvas);

  // --- Chart.js ---
  const { Chart } = await import('https://esm.sh/chart.js@4/auto');
  let chart = null;

  // --- Restore state ---
  const saved = ctx.state;
  let currentCountry = saved.country || 'ES';
  let currentIndicator = saved.indicator || 'NY.GDP.PCAP.CD';
  const currentFrom = saved.from || 1990;
  const currentTo = saved.to || 2024;

  indicatorSelect.value = currentIndicator;
  fromInput.value = currentFrom;
  toInput.value = currentTo;

  // --- Load country list ---
  const cRes = await ctx.data.http({
    url: 'https://api.worldbank.org/v2/country?format=json&per_page=300',
    cacheSeconds: 3600,
  });

  let countries = [];
  if (cRes.status === 200 && Array.isArray(cRes.data) && cRes.data[1]) {
    countries = cRes.data[1]
      .filter(c => c.region && c.region.value !== 'Aggregates' && c.iso2Code && c.name)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  if (!countries.length) {
    // minimal fallback
    countries = [
      { iso2Code: 'ES', name: 'Spain' },
      { iso2Code: 'US', name: 'United States' },
      { iso2Code: 'DE', name: 'Germany' },
      { iso2Code: 'CN', name: 'China' },
      { iso2Code: 'JP', name: 'Japan' },
      { iso2Code: 'GB', name: 'United Kingdom' },
      { iso2Code: 'FR', name: 'France' },
      { iso2Code: 'BR', name: 'Brazil' },
    ];
  }

  countries.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.iso2Code;
    opt.textContent = c.name;
    if (c.iso2Code === currentCountry) opt.selected = true;
    countrySelect.appendChild(opt);
  });

  // --- Fetch data & draw chart ---
  async function loadData() {
    const country = countrySelect.value;
    const indicator = indicatorSelect.value;
    const from = parseInt(fromInput.value);
    const to = parseInt(toInput.value);

    if (from > to) { statusEl.textContent = 'Start year must be ≤ end year.'; return; }

    ctx.setState({ country, indicator, from, to });
    statusEl.textContent = 'Loading…';

    const url = `https://api.worldbank.org/v2/country/${country.toLowerCase()}/indicator/${indicator}?format=json&per_page=100&date=${from}:${to}`;
    const res = await ctx.data.http({ url, cacheSeconds: 300 });

    if (res.status !== 200) {
      statusEl.textContent = `Error ${res.status}: ${res.text?.slice(0, 120) || 'unknown error'}`;
      return;
    }
    if (!Array.isArray(res.data) || !res.data[1]) {
      statusEl.textContent = 'No data found for this indicator / country.';
      if (chart) { chart.destroy(); chart = null; }
      return;
    }

    const rows = res.data[1]
      .filter(r => r.value !== null && r.value !== undefined)
      .sort((a, b) => parseInt(a.date) - parseInt(b.date));

    if (!rows.length) {
      statusEl.textContent = 'No data available for the selected period.';
      if (chart) { chart.destroy(); chart = null; }
      return;
    }

    const indMeta = indicators.find(i => i.code === indicator) || { label: indicator };
    const countryName = countries.find(c => c.iso2Code === country)?.name || country;
    const labels = rows.map(r => r.date);
    const values = rows.map(r => r.value);
    const maxVal = Math.max(...values.map(Math.abs));

    // Smart y-axis formatter
    let yFmt;
    if (indicator === 'NY.GDP.MKTP.CD' || indicator === 'NY.GDP.PCAP.CD') {
      if (maxVal >= 1e12)      yFmt = v => `$${(v/1e12).toFixed(2)}T`;
      else if (maxVal >= 1e9)  yFmt = v => `$${(v/1e9).toFixed(1)}B`;
      else if (maxVal >= 1e6)  yFmt = v => `$${(v/1e6).toFixed(1)}M`;
      else                     yFmt = v => `$${v.toLocaleString()}`;
    } else if (indicator === 'SP.POP.TOTL') {
      if (maxVal >= 1e9)       yFmt = v => `${(v/1e9).toFixed(2)}B`;
      else if (maxVal >= 1e6)  yFmt = v => `${(v/1e6).toFixed(1)}M`;
      else                     yFmt = v => v.toLocaleString();
    } else {
      yFmt = v => Number.isInteger(v) ? v.toString() : v.toFixed(1);
    }

    statusEl.textContent = `${countryName} · ${indMeta.label} · ${rows[0].date}–${rows[rows.length-1].date}`;

    const accent = colors.accent || '#6366f1';
    const gridColor = colors.grid + '55';
    const textColor = colors.text;

    const cfg = {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: indMeta.label,
          data: values,
          borderColor: accent,
          backgroundColor: accent + '28',
          borderWidth: 2.5,
          pointRadius: labels.length > 50 ? 2 : 4,
          pointHoverRadius: 7,
          fill: true,
          tension: 0.3,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 400 },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: items => `Year: ${items[0].label}`,
              label: item => `  ${yFmt(item.parsed.y)}`,
            },
            backgroundColor: dark ? '#1e1e2e' : '#ffffff',
            titleColor: textColor,
            bodyColor: textColor,
            borderColor: colors.grid,
            borderWidth: 1,
            padding: 10,
          },
        },
        scales: {
          x: {
            ticks: { color: textColor, maxTicksLimit: 14, font: { size: 11 } },
            grid: { color: gridColor },
          },
          y: {
            ticks: { color: textColor, callback: v => yFmt(v), font: { size: 11 } },
            grid: { color: gridColor },
          },
        },
      },
    };

    if (chart) {
      chart.data = cfg.data;
      chart.options = cfg.options;
      chart.update('active');
    } else {
      chart = new Chart(canvas, cfg);
    }
  }

  await loadData();

  countrySelect.addEventListener('change', loadData);
  indicatorSelect.addEventListener('change', loadData);
  fromInput.addEventListener('change', loadData);
  toInput.addEventListener('change', loadData);

  ctx.onThemeChange(() => {
    ctx.mount.style.background = ctx.theme.colors.background;
    ctx.mount.style.color = ctx.theme.colors.text;
    loadData();
  });

  ctx.onCleanup(() => {
    if (chart) { chart.destroy(); chart = null; }
  });
}
