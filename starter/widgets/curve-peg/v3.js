
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ──────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    display: flex; flex-direction: column;
    height: 100%; overflow: hidden;
  `;

  // Tab bar
  const tabs = document.createElement('div');
  tabs.style.cssText = `
    display: flex; gap: 4px; padding: 10px 12px 0;
    border-bottom: 1px solid ${colors.grid};
  `;
  const mkTab = (label, active) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = `
      padding: 6px 16px; border: none; border-radius: 6px 6px 0 0;
      cursor: pointer; font-size: 13px; font-weight: 600;
      background: ${active ? colors.accent : 'transparent'};
      color: ${active ? '#fff' : colors.text};
      opacity: ${active ? 1 : 0.6};
      transition: background .15s, opacity .15s;
    `;
    return b;
  };
  const tabPeg = mkTab('Peg Watch', true);
  const tabPair = mkTab('Pair View', false);
  tabs.append(tabPeg, tabPair);
  ctx.mount.appendChild(tabs);

  // Panel container
  const body = document.createElement('div');
  body.style.cssText = 'flex:1; overflow:auto; padding: 10px 12px;';
  ctx.mount.appendChild(body);

  // ── Stablecoin registry ─────────────────────────────────────────────────
  const COINS = [
    { name: 'USDT',   addr: '0xdac17f958d2ee523a2206206994597c13d831ec7', color: '#26a17b' },
    { name: 'USDC',   addr: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', color: '#2775ca' },
    { name: 'DAI',    addr: '0x6b175474e89094c44da98b954eedeac495271d0f', color: '#f5ac37' },
    { name: 'crvUSD', addr: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', color: '#e64980' },
    { name: 'FRAX',   addr: '0x853d955acef822db058eb8505911ed77f175b99e', color: '#000000' },
    { name: 'TUSD',   addr: '0x0000000000085d4780b73119b644ae5ecd22b376', color: '#002868' },
  ];

  // ── Shared state ────────────────────────────────────────────────────────
  let currentTab = 'peg';
  let coinData = null; // populated by loadPegData

  // ── Helpers ─────────────────────────────────────────────────────────────
  const bpColor = bp => {
    const a = Math.abs(bp);
    if (a < 5)  return '#22c55e';
    if (a < 20) return '#f59e0b';
    return '#ef4444';
  };
  const fmt2 = n => n.toFixed(4);
  const fmtBp = bp => {
    const s = bp >= 0 ? '+' : '';
    return `${s}${bp.toFixed(1)} bp`;
  };
  const dayMs = 86400000;

  // ── PEG WATCH ───────────────────────────────────────────────────────────
  async function loadPegData() {
    const now = Math.floor(Date.now() / 1000);
    const start = now - 30 * 86400;
    const chain = 'ethereum';

    const results = await Promise.all(COINS.map(async coin => {
      try {
        const url = `https://prices.curve.finance/v1/usd_price/${chain}/${coin.addr}/history?interval=day&start=${start}&end=${now}`;
        const resp = await ctx.data.http({ url, cacheSeconds: 3600 });
        if (resp.status !== 200) return null;
        const pts = (resp.data?.data || []).map(p => ({
          t: new Date(p.timestamp.endsWith('Z') ? p.timestamp : p.timestamp + 'Z').getTime(),
          price: p.price,
          devBp: (p.price - 1) * 10000,
        })).sort((a, b) => a.t - b.t);
        if (!pts.length) return null;
        const latest = pts[pts.length - 1];
        const absBps = pts.map(p => Math.abs(p.devBp));
        const maxIdx = absBps.indexOf(Math.max(...absBps));
        const minDev = Math.min(...pts.map(p => p.devBp));
        const maxDev = Math.max(...pts.map(p => p.devBp));
        const avgDev = pts.reduce((s, p) => s + p.devBp, 0) / pts.length;
        return {
          ...coin, pts, latest,
          worstBp: Math.abs(pts[maxIdx].devBp),
          worstPt: pts[maxIdx],
          minDev, maxDev, avgDev,
        };
      } catch { return null; }
    }));
    return results.filter(Boolean).sort((a, b) => b.worstBp - a.worstBp);
  }

  function drawSparkline(canvas, pts, worstPt, coinColor) {
    const W = canvas.width, H = canvas.height;
    const gc = canvas.getContext('2d');
    gc.clearRect(0, 0, W, H);

    const devs = pts.map(p => p.devBp);
    const lo = Math.min(...devs, -2), hi = Math.max(...devs, 2);
    const pad = { t: 12, b: 18, l: 4, r: 4 };
    const cw = W - pad.l - pad.r, ch = H - pad.t - pad.b;

    const x = i => pad.l + (i / (pts.length - 1)) * cw;
    const y = v => pad.t + ch - ((v - lo) / (hi - lo)) * ch;

    // zero line
    const zy = y(0);
    gc.strokeStyle = dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.12)';
    gc.setLineDash([3, 3]);
    gc.lineWidth = 1;
    gc.beginPath(); gc.moveTo(pad.l, zy); gc.lineTo(pad.l + cw, zy); gc.stroke();
    gc.setLineDash([]);

    // fill
    gc.beginPath();
    pts.forEach((p, i) => i === 0 ? gc.moveTo(x(i), y(p.devBp)) : gc.lineTo(x(i), y(p.devBp)));
    gc.lineTo(x(pts.length - 1), zy); gc.lineTo(x(0), zy); gc.closePath();
    gc.fillStyle = coinColor + '28';
    gc.fill();

    // line
    gc.beginPath();
    pts.forEach((p, i) => i === 0 ? gc.moveTo(x(i), y(p.devBp)) : gc.lineTo(x(i), y(p.devBp)));
    gc.strokeStyle = coinColor;
    gc.lineWidth = 1.5;
    gc.stroke();

    // worst mark
    const wi = pts.indexOf(worstPt);
    if (wi >= 0) {
      const wx = x(wi), wy = y(worstPt.devBp);
      gc.strokeStyle = '#ef4444';
      gc.lineWidth = 1;
      gc.setLineDash([2, 2]);
      gc.beginPath(); gc.moveTo(wx, pad.t); gc.lineTo(wx, pad.t + ch); gc.stroke();
      gc.setLineDash([]);
      gc.beginPath(); gc.arc(wx, wy, 4, 0, Math.PI * 2);
      gc.strokeStyle = '#ef4444'; gc.lineWidth = 2;
      gc.fillStyle = colors.background; gc.fill(); gc.stroke();

      // pill label
      const d = new Date(worstPt.t);
      const dateStr = `${d.getMonth() + 1}/${d.getDate()}`;
      const bpStr = fmtBp(worstPt.devBp);
      const label = `${dateStr} ${bpStr}`;
      gc.font = '9px system-ui,sans-serif';
      const tw = gc.measureText(label).width;
      const lx = Math.min(Math.max(wx - tw / 2 - 4, 0), W - tw - 8);
      const ly = wy < pad.t + ch * 0.4 ? wy + 8 : wy - 20;
      gc.fillStyle = dark ? 'rgba(30,30,30,0.92)' : 'rgba(255,255,255,0.92)';
      gc.strokeStyle = '#ef4444';
      gc.lineWidth = 1;
      const rr = 3;
      const rx = lx, ry = ly, rw = tw + 8, rh = 14;
      gc.beginPath();
      gc.moveTo(rx + rr, ry); gc.lineTo(rx + rw - rr, ry);
      gc.quadraticCurveTo(rx + rw, ry, rx + rw, ry + rr);
      gc.lineTo(rx + rw, ry + rh - rr);
      gc.quadraticCurveTo(rx + rw, ry + rh, rx + rw - rr, ry + rh);
      gc.lineTo(rx + rr, ry + rh);
      gc.quadraticCurveTo(rx, ry + rh, rx, ry + rh - rr);
      gc.lineTo(rx, ry + rr);
      gc.quadraticCurveTo(rx, ry, rx + rr, ry);
      gc.closePath();
      gc.fill(); gc.stroke();
      gc.fillStyle = '#ef4444';
      gc.fillText(label, lx + 4, ly + 10);
    }

    // latest dot
    const li = pts.length - 1;
    const lx2 = x(li), ly2 = y(pts[li].devBp);
    gc.beginPath(); gc.arc(lx2, ly2, 4, 0, Math.PI * 2);
    gc.fillStyle = bpColor(pts[li].devBp);
    gc.strokeStyle = colors.background;
    gc.lineWidth = 1.5;
    gc.fill(); gc.stroke();
  }

  function renderPegWatch(data) {
    body.innerHTML = '';
    const grid = document.createElement('div');
    grid.style.cssText = `
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
      gap: 10px;
    `;
    data.forEach((coin, rank) => {
      const card = document.createElement('div');
      card.style.cssText = `
        background: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'};
        border: 1px solid ${colors.grid};
        border-radius: 10px; padding: 10px 12px 8px;
        display: flex; flex-direction: column; gap: 4px;
      `;

      const header = document.createElement('div');
      header.style.cssText = 'display:flex; align-items:center; gap:8px;';
      const rankBadge = document.createElement('span');
      rankBadge.textContent = `#${rank + 1}`;
      rankBadge.style.cssText = `
        font-size: 10px; font-weight: 700; color: ${colors.text}; opacity: 0.4;
        min-width: 20px;
      `;
      const dot = document.createElement('span');
      dot.style.cssText = `width:10px;height:10px;border-radius:50%;background:${coin.color};flex-shrink:0;`;
      const nameEl = document.createElement('span');
      nameEl.textContent = coin.name;
      nameEl.style.cssText = 'font-weight:700; font-size:14px;';
      const price = document.createElement('span');
      price.textContent = `$${fmt2(coin.latest.price)}`;
      price.style.cssText = 'font-size:13px; margin-left:auto; opacity:0.8;';
      const devEl = document.createElement('span');
      devEl.textContent = fmtBp(coin.latest.devBp);
      devEl.style.cssText = `font-size:12px; font-weight:700; color:${bpColor(coin.latest.devBp)};`;
      header.append(rankBadge, dot, nameEl, price, devEl);

      const canvas = document.createElement('canvas');
      const dpr = window.devicePixelRatio || 1;
      canvas.style.cssText = 'width:100%;height:70px;display:block;';
      canvas.width = 280 * dpr; canvas.height = 70 * dpr;
      canvas.getContext('2d').scale(dpr, dpr);

      const stats = document.createElement('div');
      stats.style.cssText = `
        display:flex; gap:12px; font-size:10px; opacity:0.6; padding-top:2px;
      `;
      const mkStat = (label, val) => {
        const s = document.createElement('span');
        s.innerHTML = `<b>${label}</b> ${val}`;
        return s;
      };
      stats.append(
        mkStat('Worst', fmtBp(coin.worstBp)),
        mkStat('30d Lo', fmtBp(coin.minDev)),
        mkStat('30d Hi', fmtBp(coin.maxDev)),
        mkStat('Avg', fmtBp(coin.avgDev)),
      );

      card.append(header, canvas, stats);
      grid.appendChild(card);

      requestAnimationFrame(() => {
        const rect = canvas.getBoundingClientRect();
        if (rect.width > 0) {
          canvas.width = rect.width * dpr;
          canvas.height = 70 * dpr;
          canvas.getContext('2d').scale(dpr, dpr);
          drawSparkline(canvas, coin.pts, coin.worstPt, coin.color);
        } else {
          drawSparkline(canvas, coin.pts, coin.worstPt, coin.color);
        }
      });
    });
    body.appendChild(grid);
  }

  // ── PAIR VIEW ────────────────────────────────────────────────────────────
  // Pool registry – well-known Curve pools for stablecoin pairs (Ethereum)
  const POOLS = {
    'USDT-USDC': { pool: '0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7', main: '0xdac17f958d2ee523a2206206994597c13d831ec7', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    'USDC-DAI':  { pool: '0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7', main: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', ref: '0x6b175474e89094c44da98b954eedeac495271d0f' },
    'USDT-DAI':  { pool: '0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7', main: '0xdac17f958d2ee523a2206206994597c13d831ec7', ref: '0x6b175474e89094c44da98b954eedeac495271d0f' },
    'crvUSD-USDT': { pool: '0x390f3595bca2df7d23783dfd126427cceb997bf4', main: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', ref: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
    'crvUSD-USDC': { pool: '0x4dece678ceceb27446b35c672dc7d61f30bad69e', main: '0xf939e0a03fb07f59a73314e73794be0e57ac1b4e', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
    'FRAX-USDC': { pool: '0xdcef968d416a41cdac0ed8702fac8128a64241a2', main: '0x853d955acef822db058eb8505911ed77f175b99e', ref: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
  };

  let pairState = { pairKey: Object.keys(POOLS)[0], interval: '1h' };
  let pairChart = null;

  async function renderPairView() {
    body.innerHTML = '';

    // Controls bar
    const ctrl = document.createElement('div');
    ctrl.style.cssText = 'display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:12px;';

    // Pair selector
    const pairSel = document.createElement('select');
    pairSel.style.cssText = `
      background:${dark ? '#1e1e2e' : '#f4f4f8'}; color:${colors.text};
      border:1px solid ${colors.grid}; border-radius:6px;
      padding:5px 10px; font-size:13px; cursor:pointer;
    `;
    Object.keys(POOLS).forEach(k => {
      const opt = document.createElement('option');
      opt.value = k; opt.textContent = k;
      if (k === pairState.pairKey) opt.selected = true;
      pairSel.appendChild(opt);
    });

    // Interval buttons
    const intervals = ['1h', '4h', '1d'];
    const iWrap = document.createElement('div');
    iWrap.style.cssText = 'display:flex; gap:4px; margin-left:auto;';
    const iBtns = {};
    intervals.forEach(iv => {
      const b = document.createElement('button');
      b.textContent = iv;
      const active = iv === pairState.interval;
      b.style.cssText = `
        padding:4px 10px; border-radius:5px; border:1px solid ${colors.grid};
        background:${active ? colors.accent : 'transparent'};
        color:${active ? '#fff' : colors.text};
        font-size:12px; font-weight:600; cursor:pointer;
      `;
      iBtns[iv] = b;
      iWrap.appendChild(b);
    });

    ctrl.append(pairSel, iWrap);

    // Chart area
    const chartWrap = document.createElement('div');
    chartWrap.style.cssText = 'flex:1; min-height:300px; position:relative;';
    const statusEl = document.createElement('div');
    statusEl.style.cssText = `
      position:absolute; top:50%; left:50%; transform:translate(-50%,-50%);
      font-size:13px; opacity:0.5;
    `;
    statusEl.textContent = 'Loading…';
    chartWrap.appendChild(statusEl);

    // Info strip
    const infoStrip = document.createElement('div');
    infoStrip.style.cssText = `
      display:flex; gap:16px; font-size:11px; opacity:0.6;
      padding-top:6px; flex-wrap:wrap;
    `;

    body.append(ctrl, chartWrap, infoStrip);

    // Chart.js
    const { Chart, registerables } = await import('https://esm.sh/chart.js@4/auto');

    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block;';
    chartWrap.style.cssText = 'flex:1; height:320px; position:relative;';

    async function loadPair() {
      statusEl.textContent = 'Loading…';
      statusEl.style.display = 'block';
      if (pairChart) { pairChart.destroy(); pairChart = null; }
      chartWrap.innerHTML = '';
      chartWrap.appendChild(statusEl);

      const info = POOLS[pairState.pairKey];
      const now = Math.floor(Date.now() / 1000);
      const lookback = pairState.interval === '1d' ? 90 * 86400
                     : pairState.interval === '4h' ? 30 * 86400
                     : 7 * 86400;
      const start = now - lookback;

      const aggMap = { '1h': [1, 'hour'], '4h': [4, 'hour'], '1d': [1, 'day'] };
      const [aggNum, aggUnit] = aggMap[pairState.interval];

      const url = `https://prices.curve.finance/v1/ohlc/ethereum/${info.pool}?main_token=${info.main}&reference_token=${info.ref}&agg_number=${aggNum}&agg_units=${aggUnit}&start=${start}&end=${now}`;
      const resp = await ctx.data.http({ url, cacheSeconds: 300 });
      if (resp.status !== 200 || !resp.data?.data?.length) {
        statusEl.textContent = 'No pool data available for this pair.';
        return;
      }

      const raw = resp.data.data.sort((a, b) => a.time - b.time);
      const labels = raw.map(d => {
        const dt = new Date(d.time * 1000);
        return pairState.interval === '1d'
          ? dt.toLocaleDateString('en-US', { month:'short', day:'numeric' })
          : dt.toLocaleString('en-US', { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false });
      });
      const closes = raw.map(d => d.close);
      const highs = raw.map(d => d.high);
      const lows = raw.map(d => d.low);

      // stats
      const latestRate = closes[closes.length - 1];
      const minRate = Math.min(...lows);
      const maxRate = Math.max(...highs);
      const worstDevBp = Math.max(
        Math.abs(maxRate - 1) * 10000,
        Math.abs(minRate - 1) * 10000
      );
      const worstIdx = closes.reduce((bi, v, i, arr) => Math.abs(arr[i] - 1) > Math.abs(arr[bi] - 1) ? i : bi, 0);
      const worstDate = labels[worstIdx];
      const worstRate = closes[worstIdx];

      infoStrip.innerHTML = '';
      const mkI = (label, val) => {
        const s = document.createElement('span');
        s.innerHTML = `<b>${label}</b> ${val}`;
        infoStrip.appendChild(s);
      };
      mkI('Rate', latestRate.toFixed(6));
      mkI('Deviation', fmtBp((latestRate - 1) * 10000));
      mkI('Range', `${minRate.toFixed(5)} – ${maxRate.toFixed(5)}`);
      mkI('Worst', `${worstDate} ${fmtBp((worstRate - 1) * 10000)}`);

      statusEl.style.display = 'none';
      chartWrap.appendChild(canvas);

      const accentHex = colors.accent;

      pairChart = new Chart(canvas, {
        type: 'line',
        data: {
          labels,
          datasets: [
            {
              label: `${pairState.pairKey} rate`,
              data: closes,
              borderColor: accentHex,
              backgroundColor: accentHex + '18',
              borderWidth: 1.5,
              pointRadius: 0,
              fill: true,
              tension: 0,
              order: 1,
            },
            {
              label: 'High',
              data: highs,
              borderColor: 'transparent',
              backgroundColor: accentHex + '10',
              borderWidth: 0,
              pointRadius: 0,
              fill: 2,
              tension: 0,
              order: 2,
            },
            {
              label: 'Low',
              data: lows,
              borderColor: 'transparent',
              backgroundColor: accentHex + '10',
              borderWidth: 0,
              pointRadius: 0,
              fill: false,
              tension: 0,
              order: 3,
            },
          ],
        },
        plugins: [{
          id: 'pegLine',
          beforeDraw(chart) {
            const { ctx: c, chartArea: { left, right, top, bottom }, scales: { y } } = chart;
            if (!y) return;
            const py = y.getPixelForValue(1);
            c.save();
            c.strokeStyle = dark ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)';
            c.lineWidth = 1;
            c.setLineDash([5, 4]);
            c.beginPath(); c.moveTo(left, py); c.lineTo(right, py); c.stroke();
            c.setLineDash([]);
            c.restore();
          }
        }, {
          id: 'worstMark',
          afterDraw(chart) {
            const { ctx: c, chartArea, scales: { x, y } } = chart;
            if (!x || !y) return;
            const px = x.getPixelForValue(worstIdx);
            const py = y.getPixelForValue(worstRate);
            // vertical guide
            c.save();
            c.strokeStyle = '#ef4444';
            c.lineWidth = 1;
            c.setLineDash([3, 3]);
            c.beginPath(); c.moveTo(px, chartArea.top); c.lineTo(px, chartArea.bottom); c.stroke();
            c.setLineDash([]);
            // dot
            c.beginPath(); c.arc(px, py, 5, 0, Math.PI * 2);
            c.strokeStyle = '#ef4444'; c.lineWidth = 2;
            c.fillStyle = colors.background; c.fill(); c.stroke();
            // label pill
            const label = `${worstDate} ${fmtBp((worstRate - 1) * 10000)}`;
            c.font = '10px system-ui,sans-serif';
            const tw = c.measureText(label).width;
            const lx = Math.min(Math.max(px - tw / 2 - 5, chartArea.left), chartArea.right - tw - 10);
            const ly = py < (chartArea.top + chartArea.bottom) / 2 ? py + 10 : py - 26;
            const rw = tw + 10, rh = 16, rr = 4;
            c.fillStyle = dark ? 'rgba(20,20,30,0.92)' : 'rgba(255,255,255,0.92)';
            c.strokeStyle = '#ef4444'; c.lineWidth = 1;
            c.beginPath();
            c.moveTo(lx + rr, ly); c.lineTo(lx + rw - rr, ly);
            c.quadraticCurveTo(lx + rw, ly, lx + rw, ly + rr);
            c.lineTo(lx + rw, ly + rh - rr);
            c.quadraticCurveTo(lx + rw, ly + rh, lx + rw - rr, ly + rh);
            c.lineTo(lx + rr, ly + rh);
            c.quadraticCurveTo(lx, ly + rh, lx, ly + rh - rr);
            c.lineTo(lx, ly + rr);
            c.quadraticCurveTo(lx, ly, lx + rr, ly);
            c.closePath();
            c.fill(); c.stroke();
            c.fillStyle = '#ef4444';
            c.fillText(label, lx + 5, ly + 11);
            c.restore();
          }
        }],
        options: {
          responsive: true, maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: dark ? '#1e1e2e' : '#fff',
              titleColor: colors.text,
              bodyColor: colors.text,
              borderColor: colors.grid,
              borderWidth: 1,
              callbacks: {
                label: item => {
                  if (item.datasetIndex !== 0) return null;
                  const v = item.raw;
                  const bp = (v - 1) * 10000;
                  return ` Rate: ${v.toFixed(6)}  (${fmtBp(bp)})`;
                }
              }
            },
          },
          scales: {
            x: {
              ticks: {
                color: colors.text + '99',
                maxTicksLimit: 8,
                maxRotation: 0,
                font: { size: 10 },
              },
              grid: { color: colors.grid + '55' },
            },
            y: {
              ticks: {
                color: colors.text + '99',
                font: { size: 10 },
                callback: v => v.toFixed(4),
              },
              grid: { color: colors.grid + '55' },
            },
          },
        },
      });
    }

    // Event handlers
    pairSel.addEventListener('change', () => {
      pairState.pairKey = pairSel.value;
      loadPair();
    });
    intervals.forEach(iv => {
      iBtns[iv].addEventListener('click', () => {
        pairState.interval = iv;
        intervals.forEach(x => {
          const active = x === iv;
          iBtns[x].style.background = active ? colors.accent : 'transparent';
          iBtns[x].style.color = active ? '#fff' : colors.text;
        });
        loadPair();
      });
    });

    loadPair();
  }

  // ── Tab switching ────────────────────────────────────────────────────────
  tabPeg.addEventListener('click', async () => {
    if (currentTab === 'peg') return;
    currentTab = 'peg';
    tabPeg.style.background = colors.accent; tabPeg.style.color = '#fff'; tabPeg.style.opacity = '1';
    tabPair.style.background = 'transparent'; tabPair.style.color = colors.text; tabPair.style.opacity = '0.6';
    if (pairChart) { pairChart.destroy(); pairChart = null; }
    if (coinData) renderPegWatch(coinData);
    else {
      body.innerHTML = '<div style="padding:20px;opacity:0.5;font-size:13px;">Loading…</div>';
      coinData = await loadPegData();
      renderPegWatch(coinData);
    }
  });

  tabPair.addEventListener('click', async () => {
    if (currentTab === 'pair') return;
    currentTab = 'pair';
    tabPair.style.background = colors.accent; tabPair.style.color = '#fff'; tabPair.style.opacity = '1';
    tabPeg.style.background = 'transparent'; tabPeg.style.color = colors.text; tabPeg.style.opacity = '0.6';
    renderPairView();
  });

  // ── Initial load ─────────────────────────────────────────────────────────
  body.innerHTML = '<div style="padding:20px;opacity:0.5;font-size:13px;">Loading Curve price data…</div>';
  coinData = await loadPegData();
  renderPegWatch(coinData);

  ctx.onCleanup(() => {
    if (pairChart) { pairChart.destroy(); pairChart = null; }
  });
}
