export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── layout ──────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;overflow:hidden;box-sizing:border-box`;

  const SYMBOLS = ['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT','DOGEUSDT'];
  const stored = ctx.state.symbol || 'BTCUSDT';
  let symbol = SYMBOLS.includes(stored) ? stored : 'BTCUSDT';

  // ── header ───────────────────────────────────────────────────────────────────
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:10px;padding:10px 14px 6px;flex-shrink:0;flex-wrap:wrap`;

  const title = document.createElement('span');
  title.style.cssText = `font-size:15px;font-weight:700;letter-spacing:.3px`;

  const sel = document.createElement('select');
  sel.style.cssText = `background:${dark?'#1e2130':'#f0f2f7'};color:${colors.text};border:1px solid ${colors.grid};border-radius:6px;padding:4px 8px;font-size:13px;cursor:pointer;outline:none`;
  SYMBOLS.forEach(s => { const o = document.createElement('option'); o.value = s; o.textContent = s; sel.appendChild(o); });
  sel.value = symbol;

  // stat chips
  const mkChip = (label) => {
    const w = document.createElement('div');
    w.style.cssText = `display:flex;flex-direction:column;align-items:flex-end;margin-left:auto`;
    const lbl = document.createElement('span');
    lbl.style.cssText = `font-size:10px;color:${colors.text}88;text-transform:uppercase;letter-spacing:.5px`;
    lbl.textContent = label;
    const val = document.createElement('span');
    val.style.cssText = `font-size:13px;font-weight:600`;
    val.textContent = '—';
    w.appendChild(lbl); w.appendChild(val);
    return { el: w, val };
  };
  const chipFunding = mkChip('Funding');
  const chipVol = mkChip('Vol 24h');
  const chipOI = mkChip('OI Δ');

  header.appendChild(sel);
  header.appendChild(title);
  [chipFunding, chipVol, chipOI].forEach(c => header.appendChild(c.el));
  ctx.mount.appendChild(header);

  // ── chart area ───────────────────────────────────────────────────────────────
  const chartWrap = document.createElement('div');
  chartWrap.style.cssText = `flex:1;min-height:0;display:flex;flex-direction:column;padding:0 14px 10px`;

  const priceLabel = document.createElement('div');
  priceLabel.style.cssText = `font-size:11px;color:${colors.text}88;margin-bottom:2px;flex-shrink:0`;
  priceLabel.textContent = 'PRICE (USDT)';

  const priceCnv = document.createElement('canvas');
  priceCnv.style.cssText = `width:100%;flex:1.8;min-height:0`;

  const oiLabel = document.createElement('div');
  oiLabel.style.cssText = `font-size:11px;color:${colors.text}88;margin:4px 0 2px;flex-shrink:0`;
  oiLabel.textContent = 'OPEN INTEREST (BTC)';

  const oiCnv = document.createElement('canvas');
  oiCnv.style.cssText = `width:100%;flex:1;min-height:0`;

  const tooltip = document.createElement('div');
  tooltip.style.cssText = `position:absolute;pointer-events:none;background:${dark?'rgba(20,22,35,.92)':'rgba(255,255,255,.95)'};border:1px solid ${colors.grid};border-radius:6px;padding:6px 10px;font-size:12px;line-height:1.6;display:none;z-index:10;white-space:nowrap`;
  ctx.mount.style.position = 'relative';
  ctx.mount.appendChild(tooltip);

  chartWrap.appendChild(priceLabel);
  chartWrap.appendChild(priceCnv);
  chartWrap.appendChild(oiLabel);
  chartWrap.appendChild(oiCnv);
  ctx.mount.appendChild(chartWrap);

  // ── loading ───────────────────────────────────────────────────────────────────
  const msgEl = document.createElement('div');
  msgEl.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;color:${colors.text}99;pointer-events:none`;
  msgEl.textContent = 'Loading…';
  ctx.mount.appendChild(msgEl);

  // ── helpers ───────────────────────────────────────────────────────────────────
  const fmt = (n, d=2) => n == null ? '—' : Number(n).toLocaleString('en-US', {minimumFractionDigits:d, maximumFractionDigits:d});
  const fmtK = (n) => n >= 1e9 ? `$${(n/1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n/1e6).toFixed(1)}M` : `$${fmt(n,0)}`;
  const fmtDate = (ts) => { const d = new Date(ts*1000); return `${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:00`; };

  let priceData = [], oiData = [];

  // ── draw ─────────────────────────────────────────────────────────────────────
  function drawChart(cnv, data, color, fillColor, yLabel, fmt2) {
    const dpr = window.devicePixelRatio || 1;
    const W = cnv.clientWidth, H = cnv.clientHeight;
    if (W < 10 || H < 10) return;
    cnv.width = W * dpr; cnv.height = H * dpr;
    const g = cnv.getContext('2d');
    g.scale(dpr, dpr);

    const PAD = { t:6, r:12, b:28, l:72 };
    const cw = W - PAD.l - PAD.r;
    const ch = H - PAD.t - PAD.b;
    if (cw < 4 || ch < 4) return;

    const vals = data.map(d => d.v);
    const minV = Math.min(...vals), maxV = Math.max(...vals);
    const range = maxV - minV || 1;
    const padV = range * 0.08;
    const lo = minV - padV, hi = maxV + padV;

    const xOf = (i) => PAD.l + (i / (data.length - 1)) * cw;
    const yOf = (v) => PAD.t + (1 - (v - lo) / (hi - lo)) * ch;

    // grid
    g.strokeStyle = colors.grid; g.lineWidth = 0.5;
    for (let i = 0; i <= 4; i++) {
      const y = PAD.t + (i / 4) * ch;
      g.beginPath(); g.moveTo(PAD.l, y); g.lineTo(PAD.l + cw, y); g.stroke();
      const v = hi - (i / 4) * (hi - lo);
      g.fillStyle = colors.text + '88'; g.font = '10px system-ui'; g.textAlign = 'right';
      g.fillText(fmt2(v), PAD.l - 4, y + 3.5);
    }

    // x labels
    const step = Math.max(1, Math.floor(data.length / 6));
    g.fillStyle = colors.text + '88'; g.font = '10px system-ui'; g.textAlign = 'center';
    for (let i = 0; i < data.length; i += step) {
      const x = xOf(i);
      g.fillText(fmtDate(data[i].t), x, H - 6);
    }

    // fill
    if (data.length > 1) {
      g.beginPath(); g.moveTo(xOf(0), yOf(data[0].v));
      data.forEach((d, i) => i && g.lineTo(xOf(i), yOf(d.v)));
      g.lineTo(xOf(data.length - 1), PAD.t + ch);
      g.lineTo(xOf(0), PAD.t + ch); g.closePath();
      const grad = g.createLinearGradient(0, PAD.t, 0, PAD.t + ch);
      grad.addColorStop(0, fillColor + 'aa'); grad.addColorStop(1, fillColor + '00');
      g.fillStyle = grad; g.fill();
    }

    // line
    if (data.length > 1) {
      g.beginPath(); g.moveTo(xOf(0), yOf(data[0].v));
      data.forEach((d, i) => i && g.lineTo(xOf(i), yOf(d.v)));
      g.strokeStyle = color; g.lineWidth = 1.8; g.stroke();
    }

    return { xOf, yOf, lo, hi, PAD, W, H };
  }

  function draw() {
    if (!priceData.length || !oiData.length) return;
    drawChart(priceCnv, priceData, colors.accent, colors.accent, 'USDT', v => `$${(v/1e3).toFixed(1)}k`);
    drawChart(oiCnv, oiData, '#a78bfa', '#a78bfa', 'BTC', v => (v/1e3).toFixed(1)+'K');
  }

  // ── crosshair/tooltip ─────────────────────────────────────────────────────────
  function setupTooltip(cnv, dataArr, fmt2, labelFn) {
    cnv.addEventListener('mousemove', (e) => {
      if (!dataArr.length) return;
      const rect = cnv.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const PAD_L = 72;
      const cw = cnv.clientWidth - PAD_L - 12;
      let idx = Math.round(((mx - PAD_L) / cw) * (dataArr.length - 1));
      idx = Math.max(0, Math.min(dataArr.length - 1, idx));
      const d = dataArr[idx];
      tooltip.style.display = 'block';
      tooltip.innerHTML = `<span style="color:${colors.text}99;font-size:11px">${fmtDate(d.t)}</span><br/>${labelFn(d)}`;
      // position near cursor but inside mount
      const mRect = ctx.mount.getBoundingClientRect();
      let tx = e.clientX - mRect.left + 12;
      if (tx + 180 > mRect.width) tx = e.clientX - mRect.left - 180;
      tooltip.style.left = tx + 'px';
      tooltip.style.top = (e.clientY - mRect.top - 40) + 'px';
    });
    cnv.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });
  }

  setupTooltip(priceCnv, priceData, v => `$${fmt(v,2)}`, d => `<b>Price:</b> $${fmt(d.v,2)}`);
  setupTooltip(oiCnv, oiData, v => v.toFixed(0), d => `<b>OI:</b> ${fmt(d.v,2)} BTC`);

  // ── load data ─────────────────────────────────────────────────────────────────
  async function load(sym) {
    msgEl.style.display = 'flex'; msgEl.textContent = 'Loading…';
    priceData = []; oiData = [];
    title.textContent = sym;

    try {
      // 1) kline for price (4h, last ~10 days = 60 candles); use spot category for price proxy
      const kRes = await ctx.data.http({ url: `https://api.bybit.com/v5/market/kline?category=linear&symbol=${sym}&interval=240&limit=60`, cacheSeconds: 120 });
      if (kRes.status !== 200 || kRes.data.retCode !== 0) throw new Error(kRes.data?.retMsg || 'Kline error');
      // newest-first; reverse to ascending
      const raw = [...kRes.data.result.list].reverse();
      priceData = raw.map(r => ({ t: Math.floor(Number(r[0]) / 1000), v: Number(r[4]) }));

      // 2) OI history (4h)
      const oiRes = await ctx.data.http({ url: `https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${sym}&intervalTime=4h&limit=60`, cacheSeconds: 120 });
      if (oiRes.status !== 200 || oiRes.data.retCode !== 0) throw new Error(oiRes.data?.retMsg || 'OI error');
      // also newest-first
      const rawOI = [...oiRes.data.result.list].reverse();
      oiData = rawOI.map(r => ({ t: Math.floor(Number(r.timestamp) / 1000), v: Number(r.openInterest) }));

      // 3) Ticker for funding/vol/current OI
      const tkRes = await ctx.data.http({ url: `https://api.bybit.com/v5/market/tickers?category=linear&symbol=${sym}`, cacheSeconds: 30 });
      if (tkRes.status === 200 && tkRes.data.retCode === 0 && tkRes.data.result.list.length) {
        const tk = tkRes.data.result.list[0];
        const funding = (Number(tk.fundingRate) * 100).toFixed(4) + '%';
        const annFunding = (Number(tk.fundingRate) * 3 * 365 * 100).toFixed(1) + '% ann';
        chipFunding.val.textContent = funding;
        chipFunding.val.title = annFunding;
        chipFunding.val.style.color = Number(tk.fundingRate) >= 0 ? colors.up : colors.down;

        const vol = Number(tk.volume24h);
        const price = Number(tk.lastPrice);
        chipVol.val.textContent = fmtK(vol * price);
        chipVol.val.style.color = colors.text;
      }

      // OI change over window
      if (oiData.length >= 2) {
        const first = oiData[0].v, last = oiData[oiData.length - 1].v;
        const chg = ((last - first) / first) * 100;
        chipOI.val.textContent = (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%';
        chipOI.val.style.color = chg >= 0 ? colors.up : colors.down;
      }

      msgEl.style.display = 'none';
      draw();

    } catch (err) {
      msgEl.textContent = `Error: ${err.message}`;
    }
  }

  // ── resize ────────────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => draw());
  ro.observe(chartWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── symbol change ─────────────────────────────────────────────────────────────
  sel.addEventListener('change', () => {
    symbol = sel.value;
    ctx.setState({ symbol });
    ctx.emit('symbol', symbol);
    load(symbol);
  });

  ctx.on('symbol', (s) => {
    if (s && s !== symbol && SYMBOLS.includes(s)) {
      symbol = s; sel.value = s;
      load(symbol);
    }
  });

  // ── theme change ──────────────────────────────────────────────────────────────
  ctx.onThemeChange(() => {
    ctx.mount.style.background = ctx.theme.colors.background;
    ctx.mount.style.color = ctx.theme.colors.text;
    draw();
  });

  // ── init ─────────────────────────────────────────────────────────────────────
  await load(symbol);
}
