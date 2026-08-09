export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── State ────────────────────────────────────────────────────────────────
  let from   = ctx.state.from   || 'USD';
  let to     = ctx.state.to     || 'EUR';
  let amount = ctx.state.amount || 100;

  // ── DOM skeleton ─────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};padding:16px;box-sizing:border-box;overflow-y:auto;`;

  // Card container
  const card = document.createElement('div');
  card.style.cssText = `max-width:640px;margin:0 auto;`;
  ctx.mount.appendChild(card);

  // ── Header ────────────────────────────────────────────────────────────────
  const hdr = document.createElement('div');
  hdr.style.cssText = `font-size:13px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${colors.accent};margin-bottom:14px;`;
  hdr.textContent = 'Currency Converter · ECB Reference Rates';
  card.appendChild(hdr);

  // ── Converter row ─────────────────────────────────────────────────────────
  const row = document.createElement('div');
  row.style.cssText = `display:flex;align-items:center;gap:8px;flex-wrap:wrap;`;
  card.appendChild(row);

  const inputStyle = `padding:10px 12px;border-radius:8px;border:1.5px solid ${dark?'#444':'#d0d0d0'};background:${dark?'#1e1e1e':'#f8f8f8'};color:${colors.text};font-size:16px;font-weight:600;outline:none;`;
  const selectStyle = `padding:10px 12px;border-radius:8px;border:1.5px solid ${dark?'#444':'#d0d0d0'};background:${dark?'#1e1e1e':'#f8f8f8'};color:${colors.text};font-size:15px;font-weight:600;cursor:pointer;outline:none;appearance:auto;`;

  const amountInput = document.createElement('input');
  amountInput.type = 'number'; amountInput.min = '0'; amountInput.step = 'any';
  amountInput.value = amount;
  amountInput.style.cssText = inputStyle + 'width:120px;flex-shrink:0;';

  const fromSel = document.createElement('select');
  fromSel.style.cssText = selectStyle;

  const swapBtn = document.createElement('button');
  swapBtn.innerHTML = '⇄';
  swapBtn.title = 'Swap currencies';
  swapBtn.style.cssText = `padding:9px 13px;border-radius:8px;border:1.5px solid ${dark?'#555':'#ccc'};background:${dark?'#333':'#eee'};color:${colors.text};font-size:18px;cursor:pointer;flex-shrink:0;transition:background .15s;`;
  swapBtn.onmouseenter = () => swapBtn.style.background = colors.accent;
  swapBtn.onmouseleave = () => swapBtn.style.background = dark?'#333':'#eee';

  const toSel = document.createElement('select');
  toSel.style.cssText = selectStyle;

  row.append(amountInput, fromSel, swapBtn, toSel);

  // ── Result area ───────────────────────────────────────────────────────────
  const result = document.createElement('div');
  result.style.cssText = `margin-top:16px;padding:14px 16px;border-radius:10px;background:${dark?'#1a1a2e':'#f0f4ff'};min-height:56px;`;
  card.appendChild(result);

  const resAmount = document.createElement('div');
  resAmount.style.cssText = `font-size:26px;font-weight:700;color:${colors.accent};`;
  const resRate = document.createElement('div');
  resRate.style.cssText = `font-size:12px;color:${colors.text};opacity:.7;margin-top:4px;`;
  result.append(resAmount, resRate);

  // ── Chart section ─────────────────────────────────────────────────────────
  const chartSection = document.createElement('div');
  chartSection.style.cssText = `margin-top:22px;`;
  card.appendChild(chartSection);

  const chartLabel = document.createElement('div');
  chartLabel.style.cssText = `font-size:12px;color:${colors.text};opacity:.6;margin-bottom:8px;`;
  chartSection.appendChild(chartLabel);

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `width:100%;height:180px;display:block;border-radius:8px;`;
  chartSection.appendChild(canvas);

  // ── Load currencies first ─────────────────────────────────────────────────
  resAmount.textContent = 'Loading…';

  let currencies = {};
  try {
    const resp = await ctx.data.http({ url:'https://api.frankfurter.dev/v1/currencies', cacheSeconds:3600 });
    if (resp.status !== 200) throw new Error(`HTTP ${resp.status}`);
    currencies = resp.data;
  } catch(e) {
    resAmount.style.fontSize = '14px';
    resAmount.style.color = colors.text;
    resAmount.textContent = `Could not load currencies: ${e.message}`;
    return;
  }

  // Populate selects
  const codes = Object.keys(currencies).sort();
  [fromSel, toSel].forEach((sel, idx) => {
    codes.forEach(code => {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = `${code} – ${currencies[code]}`;
      sel.appendChild(opt);
    });
    sel.value = idx === 0 ? from : to;
  });

  // ── Chart instance ────────────────────────────────────────────────────────
  const { Chart, registerables } = await import('https://esm.sh/chart.js@4/auto');
  Chart.register(...registerables);

  let chartInstance = null;

  // ── Core fetch + render ───────────────────────────────────────────────────
  async function update() {
    from   = fromSel.value;
    to     = toSel.value;
    amount = parseFloat(amountInput.value) || 1;
    ctx.setState({ from, to, amount });
    ctx.emit('symbol', `${from}/${to}`);

    resAmount.style.fontSize = '26px';
    resAmount.style.color = colors.accent;
    resAmount.textContent = '…';
    resRate.textContent   = '';

    // Converted amount
    try {
      const r = await ctx.data.http({
        url: `https://api.frankfurter.dev/v1/latest?amount=${amount}&base=${encodeURIComponent(from)}&symbols=${encodeURIComponent(to)}`,
        cacheSeconds: 300
      });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const d = r.data;
      const converted = d.rates[to];
      const rawRate   = converted / amount;
      resAmount.textContent = `${converted.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:4})} ${to}`;
      resRate.textContent   = `1 ${from} = ${rawRate.toLocaleString(undefined,{minimumFractionDigits:4,maximumFractionDigits:6})} ${to} · ECB rate as of ${d.date}`;
    } catch(e) {
      resAmount.style.fontSize = '14px';
      resAmount.style.color = colors.text;
      resAmount.textContent = `Error: ${e.message}`;
    }

    // 90-day series
    try {
      const end   = new Date(); end.setDate(end.getDate() - 1);
      const start = new Date(end); start.setDate(start.getDate() - 90);
      const fmt   = d => d.toISOString().slice(0,10);

      const r2 = await ctx.data.http({
        url: `https://api.frankfurter.dev/v1/${fmt(start)}..${fmt(end)}?base=${encodeURIComponent(from)}&symbols=${encodeURIComponent(to)}`,
        cacheSeconds: 300
      });
      if (r2.status !== 200) throw new Error(`Series HTTP ${r2.status}`);
      const series = r2.data;
      const entries = Object.entries(series.rates).sort(([a],[b]) => a < b ? -1 : 1);
      const labels  = entries.map(([d]) => d);
      const values  = entries.map(([,v]) => v[to]);

      chartLabel.textContent = `${from}/${to} — last 90 days (ECB reference rate)`;

      const dpr = window.devicePixelRatio || 1;
      canvas.width  = canvas.offsetWidth  * dpr || 600 * dpr;
      canvas.height = canvas.offsetHeight * dpr || 180 * dpr;

      if (chartInstance) { chartInstance.destroy(); chartInstance = null; }

      const minV = Math.min(...values);
      const maxV = Math.max(...values);
      const pad  = (maxV - minV) * 0.1 || maxV * 0.05;

      chartInstance = new Chart(canvas, {
        type: 'line',
        data: {
          labels,
          datasets: [{
            data: values,
            borderColor: colors.accent,
            borderWidth: 2,
            pointRadius: 0,
            tension: 0.3,
            fill: true,
            backgroundColor: (ctx2) => {
              const g = ctx2.chart.ctx.createLinearGradient(0,0,0,canvas.height/dpr);
              g.addColorStop(0, colors.accent + '44');
              g.addColorStop(1, colors.accent + '00');
              return g;
            }
          }]
        },
        options: {
          animation: false,
          responsive: false,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: item => ` ${item.parsed.y.toFixed(5)} ${to}`
              }
            }
          },
          scales: {
            x: {
              grid: { color: colors.grid + '44' },
              ticks: {
                color: colors.text,
                maxTicksLimit: 8,
                maxRotation: 0,
                font: { size: 10 }
              }
            },
            y: {
              min: minV - pad,
              max: maxV + pad,
              grid: { color: colors.grid + '44' },
              ticks: {
                color: colors.text,
                font: { size: 10 },
                callback: v => v.toPrecision(5)
              }
            }
          }
        }
      });
    } catch(e) {
      chartLabel.textContent = `Could not load chart: ${e.message}`;
    }
  }

  // ── Swap ──────────────────────────────────────────────────────────────────
  swapBtn.onclick = () => {
    const tmp = fromSel.value;
    fromSel.value = toSel.value;
    toSel.value   = tmp;
    update();
  };

  // ── Event listeners ───────────────────────────────────────────────────────
  fromSel.onchange = update;
  toSel.onchange   = update;
  amountInput.onchange = update;
  amountInput.oninput  = () => { clearTimeout(amountInput._t); amountInput._t = setTimeout(update, 400); };

  // ── Theme reactivity ──────────────────────────────────────────────────────
  ctx.onThemeChange(() => { /* full re-render on theme flip is handled by caller */ });

  // ── Initial load ──────────────────────────────────────────────────────────
  await update();

  // Cleanup
  ctx.onCleanup(() => { if (chartInstance) chartInstance.destroy(); });
}
