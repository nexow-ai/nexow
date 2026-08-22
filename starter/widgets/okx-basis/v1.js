export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; justify-content:center; align-items:center;
    height:100%; padding:24px; box-sizing:border-box;
    background:${colors.background}; font-family:system-ui,sans-serif; gap:28px;
  `;

  const card = (label, valueId, subId) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = `
      display:flex; flex-direction:column; align-items:center; gap:6px; min-width:140px;
    `;
    const lbl = document.createElement('div');
    lbl.textContent = label;
    lbl.style.cssText = `font-size:11px; font-weight:600; letter-spacing:.08em;
      text-transform:uppercase; color:${colors.text}; opacity:.5;`;
    const val = document.createElement('div');
    val.id = valueId;
    val.textContent = '—';
    val.style.cssText = `font-size:28px; font-weight:700; color:${colors.text}; font-variant-numeric:tabular-nums;`;
    const sub = document.createElement('div');
    sub.id = subId;
    sub.style.cssText = `font-size:11px; color:${colors.text}; opacity:.45; font-variant-numeric:tabular-nums;`;
    wrap.append(lbl, val, sub);
    return wrap;
  };

  // row of two price cards
  const row = document.createElement('div');
  row.style.cssText = `display:flex; gap:40px; align-items:flex-start;`;

  const spotCard  = card('BTC Spot', 'spot-val', 'spot-chg');
  const perpCard  = card('Perp Mark', 'perp-val', 'perp-chg');

  // divider
  const div = document.createElement('div');
  div.style.cssText = `width:1px; height:64px; background:${colors.grid}; align-self:center;`;

  row.append(spotCard, div, perpCard);

  // big premium number
  const premWrap = document.createElement('div');
  premWrap.style.cssText = `display:flex; flex-direction:column; align-items:center; gap:6px;`;
  const premLabel = document.createElement('div');
  premLabel.textContent = 'Annualised Perp Premium';
  premLabel.style.cssText = `font-size:11px; font-weight:600; letter-spacing:.08em;
    text-transform:uppercase; color:${colors.text}; opacity:.5;`;
  const premVal = document.createElement('div');
  premVal.id = 'prem-val';
  premVal.textContent = '—';
  premVal.style.cssText = `font-size:56px; font-weight:800; font-variant-numeric:tabular-nums;
    line-height:1; color:${colors.accent};`;
  const premSub = document.createElement('div');
  premSub.id = 'prem-sub';
  premSub.style.cssText = `font-size:12px; color:${colors.text}; opacity:.4;`;
  premSub.textContent = 'perp mark vs spot last';
  premWrap.append(premLabel, premVal, premSub);

  // loading state shown immediately
  document.getElementById('spot-val') && (document.getElementById('spot-val').textContent = '…');

  const tsEl = document.createElement('div');
  tsEl.style.cssText = `font-size:10px; color:${colors.text}; opacity:.3; margin-top:4px;`;

  ctx.mount.append(row, premWrap, tsEl);

  // ── Helpers ───────────────────────────────────────────────────────────────
  const fmt = n => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmtChg = (now, open) => {
    const pct = (now - open) / open * 100;
    const sign = pct >= 0 ? '+' : '';
    return `${sign}${pct.toFixed(2)}% 24h`;
  };

  // ── Fetch & render ────────────────────────────────────────────────────────
  async function refresh() {
    try {
      const [spotRes, perpRes] = await Promise.all([
        ctx.data.http({ url: 'https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT', cacheSeconds: 5 }),
        ctx.data.http({ url: 'https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP', cacheSeconds: 5 }),
      ]);

      if (spotRes.status !== 200 || perpRes.status !== 200) {
        ctx.mount.querySelector('#spot-val').textContent = 'Error';
        ctx.mount.querySelector('#perp-val').textContent = 'Error';
        ctx.mount.querySelector('#prem-val').textContent = '—';
        tsEl.textContent = `HTTP ${spotRes.status} / ${perpRes.status}`;
        return;
      }

      const spotData = spotRes.data?.data?.[0];
      const perpData = perpRes.data?.data?.[0];

      if (!spotData || !perpData) {
        ctx.mount.querySelector('#spot-val').textContent = 'No data';
        return;
      }

      const spot = parseFloat(spotData.last);
      const mark = parseFloat(perpData.markPx);
      const open24 = parseFloat(spotData.open24h);

      // annualised premium = (mark/spot - 1) * 365 * 100%
      const annPrem = (mark / spot - 1) * 365 * 100;
      const premSign = annPrem >= 0 ? '+' : '';
      const premColor = annPrem >= 0 ? colors.up : colors.down;

      document.getElementById('spot-val').textContent = fmt(spot);
      document.getElementById('spot-chg').textContent = fmtChg(spot, open24);
      document.getElementById('perp-val').textContent = fmt(mark);
      document.getElementById('perp-chg').textContent = `mark price`;
      document.getElementById('prem-val').textContent = `${premSign}${annPrem.toFixed(2)}%`;
      document.getElementById('prem-val').style.color = premColor;

      const d = new Date(parseInt(spotData.ts));
      tsEl.textContent = `Updated ${d.toLocaleTimeString()}`;
    } catch (e) {
      document.getElementById('spot-val').textContent = 'Error';
      tsEl.textContent = e.message;
    }
  }

  await refresh();
  const timer = setInterval(refresh, 5000);
  ctx.onCleanup(() => clearInterval(timer));
}
