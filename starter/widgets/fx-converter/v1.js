export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Mount skeleton ---
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    box-sizing: border-box;
    padding: 24px;
    gap: 0;
  `;

  ctx.mount.innerHTML = `<div style="color:${colors.text};opacity:.5;font-size:14px;">Loading currencies…</div>`;

  // --- Load currency list ---
  const currRes = await ctx.data.http({
    url: 'https://api.frankfurter.dev/v1/currencies',
    cacheSeconds: 300,
  });

  if (currRes.status !== 200) {
    ctx.mount.innerHTML = `<div style="color:${colors.down};font-size:14px;">Failed to load currencies (${currRes.status})</div>`;
    return;
  }

  // currencies is { EUR: "Euro", USD: "US Dollar", ... }
  const currencies = currRes.data;
  const currCodes = Object.keys(currencies).sort();

  // --- Restore state ---
  const savedFrom = ctx.state.from || 'USD';
  const savedTo   = ctx.state.to   || 'EUR';
  const savedAmt  = ctx.state.amount != null ? ctx.state.amount : 1;

  // --- Build UI ---
  ctx.mount.innerHTML = '';

  const card = document.createElement('div');
  card.style.cssText = `
    width: 100%;
    max-width: 440px;
    background: ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)'};
    border-radius: 16px;
    padding: 28px 28px 24px;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 20px;
  `;
  ctx.mount.appendChild(card);

  // Title
  const title = document.createElement('div');
  title.style.cssText = `font-size: 15px; font-weight: 600; opacity: .55; letter-spacing: .04em; text-transform: uppercase;`;
  title.textContent = 'Currency Converter · ECB Reference Rates';
  card.appendChild(title);

  // Row: Amount + FROM → TO
  const row = document.createElement('div');
  row.style.cssText = `display: flex; align-items: center; gap: 10px; flex-wrap: wrap;`;
  card.appendChild(row);

  const selStyle = `
    background: ${dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.07)'};
    color: ${colors.text};
    border: 1.5px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.13)'};
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 14px;
    cursor: pointer;
    outline: none;
  `;
  const inputStyle = `
    background: ${dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.07)'};
    color: ${colors.text};
    border: 1.5px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.13)'};
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 14px;
    outline: none;
    width: 90px;
  `;

  const amtInput = document.createElement('input');
  amtInput.type = 'number';
  amtInput.min = '0';
  amtInput.step = 'any';
  amtInput.value = savedAmt;
  amtInput.style.cssText = inputStyle + 'flex: 1; min-width: 70px; max-width: 110px;';
  row.appendChild(amtInput);

  const buildSelect = (current) => {
    const sel = document.createElement('select');
    sel.style.cssText = selStyle + 'flex: 1; min-width: 100px;';
    currCodes.forEach(code => {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = `${code} — ${currencies[code]}`;
      if (code === current) opt.selected = true;
      sel.appendChild(opt);
    });
    return sel;
  };

  const fromSel = buildSelect(savedFrom);
  row.appendChild(fromSel);

  const swapBtn = document.createElement('button');
  swapBtn.textContent = '⇄';
  swapBtn.title = 'Swap currencies';
  swapBtn.style.cssText = `
    background: ${colors.accent};
    color: #fff;
    border: none;
    border-radius: 8px;
    padding: 8px 12px;
    font-size: 16px;
    cursor: pointer;
    line-height: 1;
    flex-shrink: 0;
  `;
  row.appendChild(swapBtn);

  const toSel = buildSelect(savedTo);
  row.appendChild(toSel);

  // Result area
  const resultBox = document.createElement('div');
  resultBox.style.cssText = `
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 18px 16px 14px;
    border-radius: 12px;
    background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.03)'};
    border: 1.5px solid ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.08)'};
    min-height: 88px;
    justify-content: center;
  `;
  card.appendChild(resultBox);

  const resultValue = document.createElement('div');
  resultValue.style.cssText = `font-size: 32px; font-weight: 700; color: ${colors.accent}; letter-spacing: -.5px; text-align: center;`;
  const resultRate = document.createElement('div');
  resultRate.style.cssText = `font-size: 13px; opacity: .6; text-align: center;`;
  const resultDate = document.createElement('div');
  resultDate.style.cssText = `font-size: 12px; opacity: .4; text-align: center;`;
  resultBox.appendChild(resultValue);
  resultBox.appendChild(resultRate);
  resultBox.appendChild(resultDate);

  // --- Convert function ---
  let pending = false;
  async function convert() {
    const amount = parseFloat(amtInput.value);
    const from   = fromSel.value;
    const to     = toSel.value;

    if (isNaN(amount) || amount < 0) {
      resultValue.textContent = '—';
      resultRate.textContent  = 'Enter a valid amount';
      resultDate.textContent  = '';
      return;
    }

    if (from === to) {
      const fmt = new Intl.NumberFormat(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 });
      resultValue.textContent = `${fmt.format(amount)} ${to}`;
      resultRate.textContent  = `1 ${from} = 1.0000 ${to}`;
      resultDate.textContent  = '';
      return;
    }

    if (pending) return;
    pending = true;
    resultValue.style.opacity = '0.35';
    resultValue.textContent = 'Loading…';
    resultRate.textContent  = '';
    resultDate.textContent  = '';

    ctx.setState({ from, to, amount });

    try {
      const res = await ctx.data.http({
        url: `https://api.frankfurter.dev/v1/latest?amount=${amount}&base=${from}&symbols=${to}`,
        cacheSeconds: 300,
      });

      if (res.status !== 200) {
        resultValue.textContent = `Error ${res.status}`;
        resultRate.textContent  = res.text?.slice(0, 80) || '';
        resultDate.textContent  = '';
        return;
      }

      const d = res.data;
      const converted = d.rates[to];
      const rate      = converted / amount;

      const fmtConverted = new Intl.NumberFormat(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 });
      const fmtRate      = new Intl.NumberFormat(undefined, { minimumFractionDigits: 6, maximumFractionDigits: 6 });

      resultValue.style.opacity = '1';
      resultValue.textContent = `${fmtConverted.format(converted)} ${to}`;
      resultRate.textContent  = `1 ${from} = ${fmtRate.format(rate)} ${to}`;
      resultDate.textContent  = `ECB reference rate · ${d.date}`;
    } catch (e) {
      resultValue.textContent = 'Error';
      resultRate.textContent  = e.message || String(e);
      resultDate.textContent  = '';
    } finally {
      resultValue.style.opacity = '1';
      pending = false;
    }
  }

  // --- Wire up events ---
  let debounce = null;
  const triggerConvert = () => {
    clearTimeout(debounce);
    debounce = setTimeout(convert, 350);
  };

  amtInput.addEventListener('input', triggerConvert);
  fromSel.addEventListener('change', triggerConvert);
  toSel.addEventListener('change', triggerConvert);

  swapBtn.addEventListener('click', () => {
    const tmp = fromSel.value;
    fromSel.value = toSel.value;
    toSel.value = tmp;
    triggerConvert();
  });

  // Initial conversion
  convert();

  // Theme reactivity
  ctx.onThemeChange(() => {
    // Re-render entirely on theme change
    render(ctx);
  });

  ctx.onCleanup(() => {
    clearTimeout(debounce);
  });
}
