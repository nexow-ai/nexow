export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Restore persisted state ───────────────────────────────────────────────
  const saved = ctx.state;
  let from   = saved.from   || 'USD';
  let to     = saved.to     || 'EUR';
  let amount = saved.amount != null ? saved.amount : 1;

  // ── Root styles ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    padding: 18px;
    box-sizing: border-box;
    height: 100%;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
  `;

  // ── Loading placeholder ───────────────────────────────────────────────────
  ctx.mount.innerHTML = `<div style="color:${colors.text};opacity:.5;margin:auto;">Loading currencies…</div>`;

  // ── Fetch currency list ───────────────────────────────────────────────────
  const cRes = await ctx.data.http({ url: 'https://api.frankfurter.dev/v1/currencies', cacheSeconds: 300 });
  if (cRes.status !== 200) {
    ctx.mount.innerHTML = `<div style="color:${colors.down}">Failed to load currencies (${cRes.status})</div>`;
    return;
  }
  const currencies = cRes.data; // { USD: "US Dollar", EUR: "Euro", … }
  const codes = Object.keys(currencies).sort();

  // ── Build UI ──────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    padding: 18px;
    box-sizing: border-box;
    height: 100%;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
  `;

  // Card helper
  const card = (extraStyle = '') => {
    const d = document.createElement('div');
    d.style.cssText = `
      background: ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'};
      border-radius: 12px;
      padding: 16px;
      ${extraStyle}
    `;
    return d;
  };

  // ── Converter card ────────────────────────────────────────────────────────
  const converterCard = card();
  ctx.mount.appendChild(converterCard);

  const selStyle = `
    background: ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)'};
    color: ${colors.text};
    border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
    border-radius: 8px;
    padding: 6px 10px;
    font-size: 15px;
    cursor: pointer;
    flex: 1;
    min-width: 0;
  `;
  const inputStyle = `
    background: ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)'};
    color: ${colors.text};
    border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
    border-radius: 8px;
    padding: 6px 10px;
    font-size: 15px;
    width: 110px;
    box-sizing: border-box;
  `;

  // Controls row
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';

  const amountInput = document.createElement('input');
  amountInput.type = 'number';
  amountInput.min = '0';
  amountInput.step = 'any';
  amountInput.value = amount;
  amountInput.style.cssText = inputStyle;

  const fromSel = document.createElement('select');
  fromSel.style.cssText = selStyle;

  const swapBtn = document.createElement('button');
  swapBtn.textContent = '⇄';
  swapBtn.title = 'Swap currencies';
  swapBtn.style.cssText = `
    background: ${colors.accent};
    color: #fff;
    border: none;
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 16px;
    cursor: pointer;
    flex-shrink: 0;
  `;

  const toSel = document.createElement('select');
  toSel.style.cssText = selStyle;

  // Populate selects
  codes.forEach(code => {
    [fromSel, toSel].forEach(sel => {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = `${code} – ${currencies[code]}`;
      sel.appendChild(opt);
    });
  });
  fromSel.value = from;
  toSel.value = to;

  row.append(amountInput, fromSel, swapBtn, toSel);
  converterCard.appendChild(row);

  // Result area
  const resultArea = document.createElement('div');
  resultArea.style.cssText = 'margin-top:14px;min-height:54px;';
  converterCard.appendChild(resultArea);

  // ── Chart card ────────────────────────────────────────────────────────────
  const chartCard = card('flex:1;min-height:180px;display:flex;flex-direction:column;');
  ctx.mount.appendChild(chartCard);

  const chartTitle = document.createElement('div');
  chartTitle.style.cssText = 'font-size:12px;opacity:.6;margin-bottom:8px;';
  chartCard.appendChild(chartTitle);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;flex:1;display:block;min-height:140px;';
  chartCard.appendChild(canvas);

  // ── Chart.js ──────────────────────────────────────────────────────────────
  const { Chart, registerables } = await import('https://esm.sh/chart.js@4/auto');
  Chart.register(...registerables);

  let chartInstance = null;

  // ── Main fetch & render ───────────────────────────────────────────────────
  async function update() {
    from   = fromSel.value;
    to     = toSel.value;
    amount = parseFloat(amountInput.value) || 0;
    ctx.setState({ from, to, amount });

    resultArea.innerHTML = `<span style="opacity:.5;font-size:13px;">Fetching…</span>`;

    // Conversion (latest)
    const convUrl = `https://api.frankfurter.dev/v1/latest?amount=${amount}&base=${from}&symbols=${to}`;
    const cRes2 = await ctx.data.http({ url: convUrl, cacheSeconds: 300 });

    if (cRes2.status !== 200) {
      resultArea.innerHTML = `<span style="color:${colors.down}">Error ${cRes2.status}: ${cRes2.text}</span>`;
    } else {
      const d = cRes2.data;
      const rate = d.rates[to];
      const converted = rate;
      // base rate (amount=1)
      const baseRate = (amount !== 0) ? (rate / amount) : null;

      // Determine if the date is today or older
      const today = new Date().toISOString().slice(0, 10);
      let dateNote = '';
      if (d.date === today) {
        dateNote = `Today's rate (${d.date})`;
      } else {
        // Figure out how many calendar days ago
        const diff = Math.round((Date.now() - new Date(d.date).getTime()) / 86400000);
        const dayName = new Date(d.date).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' });
        dateNote = `ECB rate from ${dayName}, ${d.date}`;
        if (diff === 1) dateNote += ' (yesterday)';
        else if (diff > 1) dateNote += ` (${diff} days ago — weekend/holiday)`;
      }

      resultArea.innerHTML = `
        <div style="font-size:26px;font-weight:700;letter-spacing:-.5px;margin-bottom:4px;">
          ${amount.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${from}
          = <span style="color:${colors.accent}">${converted != null ? converted.toLocaleString(undefined, { maximumFractionDigits: 6 }) : '—'} ${to}</span>
        </div>
        <div style="font-size:12px;opacity:.6;">
          ${baseRate != null ? `1 ${from} = ${baseRate.toFixed(6)} ${to}` : ''}
          &nbsp;·&nbsp; ${dateNote}
        </div>
      `;
    }

    // 90-day series
    const endDate = new Date().toISOString().slice(0, 10);
    const startDate = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    const seriesUrl = `https://api.frankfurter.dev/v1/${startDate}..${endDate}?base=${from}&symbols=${to}`;
    const sRes = await ctx.data.http({ url: seriesUrl, cacheSeconds: 300 });

    if (chartInstance) { chartInstance.destroy(); chartInstance = null; }

    if (sRes.status !== 200) {
      chartTitle.textContent = 'Chart unavailable';
      return;
    }

    const series = sRes.data;
    const dates = Object.keys(series.rates).sort();
    const values = dates.map(d => series.rates[d][to]);

    chartTitle.textContent = `${from} / ${to} — last 90 days (ECB reference, ${dates.length} business days)`;

    // Resize canvas properly
    const rect = chartCard.getBoundingClientRect();
    const h = Math.max(140, rect.height - 36);
    canvas.style.height = h + 'px';

    const accentRgb = colors.accent.startsWith('#')
      ? hexToRgb(colors.accent) : '99,102,241';

    chartInstance = new Chart(canvas, {
      type: 'line',
      data: {
        labels: dates,
        datasets: [{
          data: values,
          borderColor: colors.accent,
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          fill: true,
          backgroundColor: (ctx2) => {
            const gradient = ctx2.chart.ctx.createLinearGradient(0, 0, 0, ctx2.chart.height);
            gradient.addColorStop(0, `rgba(${accentRgb},.25)`);
            gradient.addColorStop(1, `rgba(${accentRgb},.0)`);
            return gradient;
          },
          tension: 0.3,
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => items[0].label,
              label: (item) => `1 ${from} = ${item.parsed.y.toFixed(6)} ${to}`,
            },
            backgroundColor: dark ? '#1e1e2e' : '#fff',
            titleColor: colors.text,
            bodyColor: colors.text,
            borderColor: dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.1)',
            borderWidth: 1,
          }
        },
        scales: {
          x: {
            ticks: {
              color: colors.text,
              maxTicksLimit: 6,
              maxRotation: 0,
              callback: (val, i) => {
                const d = dates[i];
                return d ? d.slice(5) : ''; // MM-DD
              }
            },
            grid: { color: colors.grid },
          },
          y: {
            ticks: { color: colors.text, maxTicksLimit: 5 },
            grid: { color: colors.grid },
          }
        }
      }
    });
  }

  // ── Event listeners ───────────────────────────────────────────────────────
  let debounceTimer;
  const debouncedUpdate = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(update, 400);
  };

  amountInput.addEventListener('input', debouncedUpdate);
  fromSel.addEventListener('change', update);
  toSel.addEventListener('change', update);

  swapBtn.addEventListener('click', () => {
    const tmp = fromSel.value;
    fromSel.value = toSel.value;
    toSel.value = tmp;
    update();
  });

  ctx.onCleanup(() => {
    clearTimeout(debounceTimer);
    if (chartInstance) chartInstance.destroy();
  });

  // Theme changes
  ctx.onThemeChange(() => {
    if (chartInstance) update();
  });

  // Initial load
  await update();

  // Hex → "r,g,b" helper
  function hexToRgb(hex) {
    const r = parseInt(hex.slice(1,3),16);
    const g = parseInt(hex.slice(3,5),16);
    const b = parseInt(hex.slice(5,7),16);
    return `${r},${g},${b}`;
  }
}
