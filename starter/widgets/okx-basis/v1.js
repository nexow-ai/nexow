export async function render(ctx) {
  const { background, text, grid, up, down, accent } = ctx.theme.colors;

  // --- DOM ---
  ctx.mount.style.cssText = `background:${background};color:${text};font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;box-sizing:border-box;padding:24px;gap:0;`;

  const root = document.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:28px;width:100%;max-width:480px;';
  ctx.mount.appendChild(root);

  // title
  const title = document.createElement('div');
  title.textContent = 'BTC  ·  OKX';
  title.style.cssText = `font-size:13px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;opacity:.45;`;
  root.appendChild(title);

  // prices row
  const priceRow = document.createElement('div');
  priceRow.style.cssText = 'display:grid;grid-template-columns:1fr auto 1fr;align-items:center;width:100%;gap:12px;';
  root.appendChild(priceRow);

  function priceCard(label) {
    const wrap = document.createElement('div');
    wrap.style.cssText = `background:${grid}22;border:1px solid ${grid}44;border-radius:12px;padding:18px 20px;display:flex;flex-direction:column;gap:6px;`;
    const lbl = document.createElement('div');
    lbl.textContent = label;
    lbl.style.cssText = `font-size:11px;font-weight:600;letter-spacing:.09em;text-transform:uppercase;opacity:.45;`;
    const val = document.createElement('div');
    val.textContent = '—';
    val.style.cssText = `font-size:22px;font-weight:700;letter-spacing:-.5px;font-variant-numeric:tabular-nums;`;
    wrap.appendChild(lbl);
    wrap.appendChild(val);
    return { wrap, val };
  }

  const spot = priceCard('Spot');
  spot.wrap.style.textAlign = 'right';
  priceRow.appendChild(spot.wrap);

  const sep = document.createElement('div');
  sep.textContent = 'vs';
  sep.style.cssText = `font-size:12px;opacity:.3;text-align:center;`;
  priceRow.appendChild(sep);

  const perp = priceCard('Perp Mark');
  perp.wrap.style.textAlign = 'left';
  priceRow.appendChild(perp.wrap);

  // big premium number
  const premCard = document.createElement('div');
  premCard.style.cssText = `width:100%;background:${grid}22;border:1px solid ${grid}44;border-radius:16px;padding:22px 28px;display:flex;flex-direction:column;align-items:center;gap:8px;`;
  root.appendChild(premCard);

  const premLabel = document.createElement('div');
  premLabel.textContent = 'Annualised Premium (Perp over Spot)';
  premLabel.style.cssText = `font-size:11px;font-weight:600;letter-spacing:.09em;text-transform:uppercase;opacity:.45;`;
  premCard.appendChild(premLabel);

  const premValue = document.createElement('div');
  premValue.textContent = '—';
  premValue.style.cssText = `font-size:56px;font-weight:800;letter-spacing:-2px;font-variant-numeric:tabular-nums;transition:color .3s;`;
  premCard.appendChild(premValue);

  const premSub = document.createElement('div');
  premSub.textContent = '(mark − spot) / spot × 365 × 100';
  premSub.style.cssText = `font-size:10px;opacity:.3;letter-spacing:.04em;`;
  premCard.appendChild(premSub);

  // last updated
  const updated = document.createElement('div');
  updated.style.cssText = `font-size:10px;opacity:.25;margin-top:-12px;`;
  root.appendChild(updated);

  // --- fetch & render ---
  const fmt = n => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  async function refresh() {
    try {
      const [spotRes, perpRes] = await Promise.all([
        ctx.data.http({ url: 'https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT', cacheSeconds: 4 }),
        ctx.data.http({ url: 'https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP', cacheSeconds: 4 }),
      ]);

      if (spotRes.status !== 200 || perpRes.status !== 200) {
        premValue.textContent = 'Error';
        premValue.style.color = down;
        return;
      }

      const spotPx = parseFloat(spotRes.data.data[0].last);
      const markPx = parseFloat(perpRes.data.data[0].markPx);
      const diff   = markPx - spotPx;
      // annualised premium: (mark-spot)/spot * 365 * 100 (% per year)
      const annPrem = (diff / spotPx) * 365 * 100;

      spot.val.textContent = fmt(spotPx);
      perp.val.textContent = fmt(markPx);

      const sign = annPrem >= 0 ? '+' : '';
      premValue.textContent = sign + annPrem.toFixed(2) + '%';
      premValue.style.color = annPrem >= 0 ? up : down;

      updated.textContent = 'Updated ' + new Date().toLocaleTimeString();
    } catch (e) {
      premValue.textContent = 'Error';
      premValue.style.color = down;
      updated.textContent = e.message;
    }
  }

  await refresh();
  const timer = setInterval(refresh, 5000);
  ctx.onCleanup(() => clearInterval(timer));
}
