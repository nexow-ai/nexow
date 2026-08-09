export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Indicators ──────────────────────────────────────────────────────────────
  const INDICATORS = [
    { label: 'GDP per capita',   code: 'NY.GDP.PCAP.CD',   fmt: 'currency', unit: 'USD' },
    { label: 'Inflation',        code: 'FP.CPI.TOTL.ZG',   fmt: 'percent',  unit: '%'   },
    { label: 'Unemployment',     code: 'SL.UEM.TOTL.ZS',   fmt: 'percent',  unit: '%'   },
    { label: 'Life Expectancy',  code: 'SP.DYN.LE00.IN',   fmt: 'decimal',  unit: 'yrs' },
    { label: 'Population',       code: 'SP.POP.TOTL',       fmt: 'integer',  unit: ''    },
    { label: 'CO₂ per capita',   code: 'EN.ATM.CO2E.PC',   fmt: 'decimal',  unit: 't'   },
  ];

  // ── Popular countries (initial list; full list loads async) ─────────────────
  const POPULAR = [
    { code: 'US',  name: 'United States'  },
    { code: 'CN',  name: 'China'          },
    { code: 'DE',  name: 'Germany'        },
    { code: 'FR',  name: 'France'         },
    { code: 'GB',  name: 'United Kingdom' },
    { code: 'JP',  name: 'Japan'          },
    { code: 'IN',  name: 'India'          },
    { code: 'BR',  name: 'Brazil'         },
    { code: 'CA',  name: 'Canada'         },
    { code: 'AU',  name: 'Australia'      },
    { code: 'ES',  name: 'Spain'          },
    { code: 'IT',  name: 'Italy'          },
    { code: 'MX',  name: 'Mexico'         },
    { code: 'KR',  name: 'South Korea'    },
    { code: 'RU',  name: 'Russia'         },
    { code: 'ZA',  name: 'South Africa'   },
    { code: 'NG',  name: 'Nigeria'        },
    { code: 'AR',  name: 'Argentina'      },
    { code: 'ID',  name: 'Indonesia'      },
    { code: 'SE',  name: 'Sweden'         },
  ];

  // ── Restored state ───────────────────────────────────────────────────────────
  const savedState = ctx.state || {};
  let selIndicator = savedState.indicatorCode
    ? (INDICATORS.find(i => i.code === savedState.indicatorCode) || INDICATORS[0])
    : INDICATORS[0];
  let country1 = savedState.country1 || { code: 'ES', name: 'Spain' };
  let country2 = savedState.country2 || { code: 'FR', name: 'France' };
  let allCountries = POPULAR;

  // ── Chart.js ─────────────────────────────────────────────────────────────────
  const { Chart, registerables } = await import('https://esm.sh/chart.js@4/auto');
  Chart.register(...registerables);

  // ── DOM ──────────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `display:flex;flex-direction:column;background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;height:100%;box-sizing:border-box;`;

  // Top controls
  const controls = document.createElement('div');
  controls.style.cssText = `display:flex;flex-wrap:wrap;gap:8px;padding:12px 14px 8px;align-items:center;`;

  // Country dropdowns
  const makeCountrySelect = (current, onChange) => {
    const sel = document.createElement('select');
    sel.style.cssText = `background:${colors.grid};color:${colors.text};border:none;border-radius:6px;padding:5px 9px;font-size:13px;cursor:pointer;flex:1;min-width:120px;max-width:180px;`;
    const populate = (countries) => {
      sel.innerHTML = '';
      countries.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.code;
        opt.textContent = c.name;
        if (c.code === current.code) opt.selected = true;
        sel.appendChild(opt);
      });
    };
    populate(allCountries);
    sel.addEventListener('change', () => {
      const c = allCountries.find(c => c.code === sel.value);
      if (c) onChange(c);
    });
    sel._populate = populate;
    return sel;
  };

  const vsLabel = document.createElement('span');
  vsLabel.textContent = 'vs';
  vsLabel.style.cssText = `font-size:13px;color:${colors.text};opacity:0.55;font-weight:600;`;

  const sel1 = makeCountrySelect(country1, c => { country1 = c; ctx.setState({ country1 }); fetchAndDraw(); });
  const sel2 = makeCountrySelect(country2, c => { country2 = c; ctx.setState({ country2 }); fetchAndDraw(); });

  controls.appendChild(sel1);
  controls.appendChild(vsLabel);
  controls.appendChild(sel2);

  // Indicator pills
  const pillBar = document.createElement('div');
  pillBar.style.cssText = `display:flex;flex-wrap:wrap;gap:6px;padding:0 14px 10px;`;

  const pillEls = INDICATORS.map(ind => {
    const btn = document.createElement('button');
    btn.textContent = ind.label;
    const isActive = () => selIndicator.code === ind.code;
    const styleBtn = () => {
      btn.style.cssText = `padding:4px 11px;border-radius:20px;border:none;cursor:pointer;font-size:12px;font-weight:500;transition:all .15s;
        background:${isActive() ? colors.accent : colors.grid};
        color:${isActive() ? '#fff' : colors.text};
        opacity:${isActive() ? '1' : '0.7'};`;
    };
    styleBtn();
    btn.addEventListener('click', () => {
      selIndicator = ind;
      ctx.setState({ indicatorCode: ind.code });
      pillEls.forEach(p => p._style());
      fetchAndDraw();
    });
    btn._style = styleBtn;
    pillBar.appendChild(btn);
    return btn;
  });

  // Chart area
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;position:relative;padding:0 14px 14px;min-height:0;`;
  const canvas = document.createElement('canvas');
  chartWrap.appendChild(canvas);

  // Status label
  const status = document.createElement('div');
  status.style.cssText = `position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);font-size:14px;color:${colors.text};opacity:0.5;pointer-events:none;`;
  status.textContent = 'Loading…';
  chartWrap.appendChild(status);

  ctx.mount.appendChild(controls);
  ctx.mount.appendChild(pillBar);
  ctx.mount.appendChild(chartWrap);

  // ── Chart instance ───────────────────────────────────────────────────────────
  let chart = null;

  const COLOR_A = '#4f83f0';
  const COLOR_B = '#f06060';

  const fmtValue = (v, fmt, unit) => {
    if (v == null) return '—';
    if (fmt === 'currency') {
      if (Math.abs(v) >= 1e9) return '$' + (v / 1e9).toFixed(1) + 'B';
      if (Math.abs(v) >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
      if (Math.abs(v) >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
      return '$' + v.toFixed(0);
    }
    if (fmt === 'percent') return v.toFixed(1) + '%';
    if (fmt === 'integer') {
      if (Math.abs(v) >= 1e9) return (v / 1e9).toFixed(2) + 'B';
      if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(1) + 'M';
      if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(0) + 'K';
      return v.toFixed(0);
    }
    return v.toFixed(2) + (unit ? ' ' + unit : '');
  };

  const drawChart = (labels, data1, data2, ind) => {
    status.style.display = 'none';

    const last1 = data1.findLast(v => v !== null);
    const last2 = data2.findLast(v => v !== null);
    const lastLabel1 = last1 != null ? fmtValue(last1, ind.fmt, ind.unit) : null;
    const lastLabel2 = last2 != null ? fmtValue(last2, ind.fmt, ind.unit) : null;

    // End-point label plugin
    const endLabelPlugin = {
      id: 'endLabels',
      afterDatasetsDraw(chart) {
        const { ctx: c } = chart;
        chart.data.datasets.forEach((ds, i) => {
          const meta = chart.getDatasetMeta(i);
          if (!meta.visible) return;
          // Find last non-null point
          let lastPt = null;
          for (let j = meta.data.length - 1; j >= 0; j--) {
            if (ds.data[j] != null) { lastPt = meta.data[j]; break; }
          }
          if (!lastPt) return;
          const label = i === 0 ? lastLabel1 : lastLabel2;
          if (!label) return;
          const x = lastPt.x;
          const y = lastPt.y;
          c.save();
          c.font = 'bold 11px system-ui,sans-serif';
          const txt = label;
          const tw = c.measureText(txt).width;
          const pad = 4;
          // badge background
          c.fillStyle = ds.borderColor;
          const bx = x + 6, by = y - 10;
          c.beginPath();
          c.roundRect(bx, by, tw + pad * 2, 18, 4);
          c.fill();
          c.fillStyle = '#fff';
          c.textBaseline = 'middle';
          c.fillText(txt, bx + pad, by + 9);
          c.restore();
        });
      }
    };

    const cfg = {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: country1.name,
            data: data1,
            borderColor: COLOR_A,
            backgroundColor: COLOR_A + '1a',
            borderWidth: 2.5,
            pointRadius: 0,
            pointHoverRadius: 5,
            fill: false,
            tension: 0.3,
            spanGaps: true,
          },
          {
            label: country2.name,
            data: data2,
            borderColor: COLOR_B,
            backgroundColor: COLOR_B + '1a',
            borderWidth: 2.5,
            pointRadius: 0,
            pointHoverRadius: 5,
            fill: false,
            tension: 0.3,
            spanGaps: true,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { right: 68, top: 10 } },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'top',
            align: 'start',
            labels: {
              color: colors.text,
              font: { size: 12, weight: '500' },
              boxWidth: 14,
              boxHeight: 3,
              padding: 14,
            },
          },
          tooltip: {
            backgroundColor: dark ? '#1e2433' : '#fff',
            titleColor: colors.text,
            bodyColor: colors.text,
            borderColor: colors.grid,
            borderWidth: 1,
            callbacks: {
              label: (ctx) => {
                const v = ctx.parsed.y;
                return ` ${ctx.dataset.label}: ${fmtValue(v, ind.fmt, ind.unit)}`;
              },
            },
          },
        },
        scales: {
          x: {
            ticks: { color: colors.text, maxTicksLimit: 10, font: { size: 11 } },
            grid: { color: colors.grid + '55' },
          },
          y: {
            ticks: {
              color: colors.text,
              font: { size: 11 },
              callback: v => fmtValue(v, ind.fmt, ''),
            },
            grid: { color: colors.grid + '55' },
          },
        },
      },
      plugins: [endLabelPlugin],
    };

    if (chart) {
      chart.destroy();
      chart = null;
    }
    chart = new Chart(canvas, cfg);
  };

  // ── Fetch + draw ─────────────────────────────────────────────────────────────
  async function fetchAndDraw() {
    if (chart) { chart.destroy(); chart = null; }
    status.style.display = '';
    status.textContent = 'Loading…';

    const ind = selIndicator;
    const codes = `${country1.code};${country2.code}`;
    const url = `https://api.worldbank.org/v2/country/${codes}/indicator/${ind.code}?format=json&per_page=200&date=1990:2024`;

    let res;
    try {
      res = await ctx.data.http({ url, cacheSeconds: 300 });
    } catch (e) {
      status.textContent = 'Error loading data: ' + e.message;
      return;
    }
    if (res.status !== 200) {
      status.textContent = `API error (${res.status})`;
      return;
    }
    const body = res.data;
    if (!Array.isArray(body) || !Array.isArray(body[1])) {
      status.textContent = 'No data available for this indicator.';
      return;
    }

    const rows = body[1].filter(r => r.value != null);
    if (!rows.length) {
      status.textContent = 'No data available for this indicator.';
      return;
    }

    // Partition by country
    const map1 = {}, map2 = {};
    rows.forEach(r => {
      const yr = parseInt(r.date);
      if (r.country.id === country1.code) map1[yr] = r.value;
      else if (r.country.id === country2.code) map2[yr] = r.value;
    });

    // Union of years, sorted ascending
    const years = Array.from(new Set([...Object.keys(map1), ...Object.keys(map2)]))
      .map(Number).sort((a, b) => a - b);

    const data1 = years.map(y => map1[y] ?? null);
    const data2 = years.map(y => map2[y] ?? null);
    const labels = years.map(String);

    drawChart(labels, data1, data2, ind);
  }

  // ── Load full country list in background ─────────────────────────────────────
  (async () => {
    try {
      const r = await ctx.data.http({
        url: 'https://api.worldbank.org/v2/country?format=json&per_page=300',
        cacheSeconds: 3600,
      });
      if (r.status === 200 && Array.isArray(r.data?.[1])) {
        const full = r.data[1]
          .filter(c => c.region?.value !== 'Aggregates' && c.name)
          .map(c => ({ code: c.id, name: c.name }))
          .sort((a, b) => a.name.localeCompare(b.name));
        allCountries = full;
        // Ensure current selections are in the list
        [country1, country2].forEach(cur => {
          if (!full.find(c => c.code === cur.code)) full.push(cur);
        });
        sel1._populate(full);
        sel2._populate(full);
        // Re-select current values
        sel1.value = country1.code;
        sel2.value = country2.code;
      }
    } catch (_) { /* keep popular list */ }
  })();

  // ── Initial fetch ────────────────────────────────────────────────────────────
  await fetchAndDraw();

  ctx.onCleanup(() => { if (chart) chart.destroy(); });
}
