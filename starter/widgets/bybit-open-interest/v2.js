export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'AVAXUSDT'];
  let symbol = ctx.state.symbol || 'BTCUSDT';
  const INTERVAL = '240'; // 4h
  const LIMIT = 60;       // ~10 days of 4h bars
  const BASE = 'https://api.bybit.com';

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text}; font-family:system-ui,sans-serif;
    box-sizing:border-box;
  `;

  ctx.mount.innerHTML = `
    <div id="header" style="display:flex;align-items:center;gap:8px;padding:10px 14px 4px;flex-shrink:0;flex-wrap:wrap;">
      <select id="sym" style="background:${dark?'#1e2230':'#f0f2f5'};color:${colors.text};border:1px solid ${colors.grid};border-radius:6px;padding:4px 8px;font-size:13px;font-weight:600;cursor:pointer;">
        ${SYMBOLS.map(s=>`<option value="${s}" ${s===symbol?'selected':''}>${s}</option>`).join('')}
      </select>
      <div id="stats" style="display:flex;gap:16px;flex:1;flex-wrap:wrap;"></div>
    </div>
    <div id="legend" style="padding:2px 14px 4px;font-size:11px;display:flex;gap:14px;flex-shrink:0;"></div>
    <div id="charts" style="flex:1;min-height:0;display:flex;flex-direction:column;gap:0;"></div>
  `;

  const statsEl  = ctx.mount.querySelector('#stats');
  const legendEl = ctx.mount.querySelector('#legend');
  const chartsEl = ctx.mount.querySelector('#charts');

  // ── Canvas helper ─────────────────────────────────────────────────────────
  function makeCanvas(flex) {
    const wrap = document.createElement('div');
    wrap.style.cssText = `flex:${flex};min-height:0;position:relative;`;
    const cv = document.createElement('canvas');
    cv.style.cssText = 'width:100%;height:100%;display:block;';
    wrap.appendChild(cv);
    chartsEl.appendChild(wrap);
    return { wrap, cv };
  }

  const { wrap: wPrice, cv: cvPrice } = makeCanvas(3);
  const { wrap: wOI,    cv: cvOI    } = makeCanvas(2);
  const { wrap: wLS,    cv: cvLS    } = makeCanvas(2);

  // Add border separators
  cvOI.parentElement.style.borderTop = `1px solid ${colors.grid}`;
  cvLS.parentElement.style.borderTop = `1px solid ${colors.grid}`;

  // Tooltip overlay on price canvas
  const tip = document.createElement('div');
  tip.style.cssText = `position:absolute;top:8px;right:10px;font-size:11px;color:${colors.text};opacity:0.75;pointer-events:none;line-height:1.6;text-align:right;`;
  wPrice.appendChild(tip);

  // ── Stat badge ────────────────────────────────────────────────────────────
  function badge(label, value, color) {
    return `<div style="display:flex;flex-direction:column;line-height:1.3;">
      <span style="font-size:10px;opacity:0.55;text-transform:uppercase;letter-spacing:.5px;">${label}</span>
      <span style="font-size:13px;font-weight:600;color:${color||colors.text};">${value}</span>
    </div>`;
  }

  function fmtNum(n, digits=2) {
    if (n >= 1e9) return (n/1e9).toFixed(digits)+'B';
    if (n >= 1e6) return (n/1e6).toFixed(digits)+'M';
    if (n >= 1e3) return (n/1e3).toFixed(digits)+'K';
    return n.toFixed(digits);
  }

  function fmtPrice(p) {
    return p >= 1000 ? p.toLocaleString('en-US',{maximumFractionDigits:1})
         : p >= 1    ? p.toFixed(4)
         : p.toFixed(6);
  }

  // ── Loading state ─────────────────────────────────────────────────────────
  statsEl.innerHTML = badge('Loading','…');

  // ── Draw utilities ────────────────────────────────────────────────────────
  function dpr() { return Math.min(window.devicePixelRatio||1, 2); }

  function sizeCanvas(cv) {
    const r = dpr();
    const w = cv.parentElement.clientWidth;
    const h = cv.parentElement.clientHeight;
    if (cv.width !== w*r || cv.height !== h*r) {
      cv.width = w*r; cv.height = h*r;
      cv.getContext('2d').scale(r,r);
    }
    return { w, h };
  }

  function buildScale(vals, h, padT=28, padB=22) {
    const mn = Math.min(...vals), mx = Math.max(...vals);
    const span = mx - mn || 1;
    const toY = v => padT + (1-(v-mn)/span)*(h-padT-padB);
    return { mn, mx, toY };
  }

  function drawGrid(ctx2d, w, h, scale, ticks=4, padL=60, padR=12, padT=28, padB=22) {
    ctx2d.strokeStyle = colors.grid; ctx2d.lineWidth = 0.5;
    for (let i=0;i<=ticks;i++) {
      const v = scale.mn + (scale.mx-scale.mn)*i/ticks;
      const y = scale.toY(v);
      ctx2d.beginPath(); ctx2d.moveTo(padL,y); ctx2d.lineTo(w-padR,y); ctx2d.stroke();
      ctx2d.fillStyle = colors.text; ctx2d.font='10px system-ui'; ctx2d.textAlign='left';
      ctx2d.globalAlpha=0.5;
      ctx2d.fillText(fmtNum(v,v>100?0:2), 2, y+3);
      ctx2d.globalAlpha=1;
    }
  }

  function drawTimeTicks(ctx2d, times, w, toX, padB, h) {
    const step = Math.ceil(times.length / 6);
    ctx2d.fillStyle = colors.text; ctx2d.font='10px system-ui'; ctx2d.textAlign='center';
    ctx2d.globalAlpha=0.45;
    for (let i=0;i<times.length;i+=step) {
      const d = new Date(times[i]*1000);
      const lbl = `${d.getMonth()+1}/${d.getDate()} ${d.getHours().toString().padStart(2,'0')}h`;
      ctx2d.fillText(lbl, toX(i), h-4);
    }
    ctx2d.globalAlpha=1;
  }

  // ── Divergence detection ─────────────────────────────────────────────────
  // For each OI bar: compare OI change and price change to classify
  // Returns array of { idx, type } where type = 'shorts'|'longs'|null
  function detectDivergence(prices, ois) {
    const n = Math.min(prices.length, ois.length);
    const result = new Array(n).fill(null);
    for (let i=1;i<n;i++) {
      const dPrice = prices[i] - prices[i-1];
      const dOI    = ois[i]   - ois[i-1];
      if (Math.abs(dOI) < ois[i]*0.001) continue; // ignore tiny OI moves
      if (dOI > 0 && dPrice < 0) result[i] = 'shorts'; // OI up, price down → shorts building
      if (dOI > 0 && dPrice > 0) result[i] = 'longs';  // OI up, price up → longs building
    }
    return result;
  }

  // ── Crosshair state ───────────────────────────────────────────────────────
  let hoverIdx = null;

  // ── Main data fetch + draw ─────────────────────────────────────────────────
  async function load() {
    statsEl.innerHTML = badge('Loading','…');
    legendEl.innerHTML = '';

    try {
      // 1. Price candles (spot for BTCUSDT etc per Bybit adapter rules)
      const klRes = await ctx.data.http({
        url: `${BASE}/v5/market/kline?category=linear&symbol=${symbol}&interval=${INTERVAL}&limit=${LIMIT}`,
        cacheSeconds: 60
      });
      if (klRes.status !== 200) throw new Error(`Kline ${klRes.status}`);
      const rawKl = klRes.data.result.list; // newest-first
      const candles = rawKl.slice().reverse().map(r => ({
        t: parseInt(r[0])/1000, o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5]
      }));

      // 2. Open Interest
      const oiRes = await ctx.data.http({
        url: `${BASE}/v5/market/open-interest?category=linear&symbol=${symbol}&intervalTime=${INTERVAL}min&limit=${LIMIT}`,
        cacheSeconds: 60
      });
      if (oiRes.status !== 200) throw new Error(`OI ${oiRes.status}`);
      const rawOI = oiRes.data.result.list;
      const oiData = rawOI.slice().reverse().map(r => ({
        t: parseInt(r.timestamp)/1000, v: +r.openInterest
      }));

      // 3. Long/Short ratio
      const lsRes = await ctx.data.http({
        url: `${BASE}/v5/market/account-ratio?category=linear&symbol=${symbol}&period=${INTERVAL}h&limit=${LIMIT}`,
        cacheSeconds: 60
      });
      if (lsRes.status !== 200) throw new Error(`L/S ratio ${lsRes.status}`);
      const rawLS = lsRes.data.result.list;
      const lsData = rawLS.slice().reverse().map(r => ({
        t: parseInt(r.timestamp)/1000, buy: +r.buyRatio, sell: +r.sellRatio
      }));

      // 4. Ticker (funding + 24h vol)
      const tkRes = await ctx.data.http({
        url: `${BASE}/v5/market/tickers?category=linear&symbol=${symbol}`,
        cacheSeconds: 30
      });
      if (tkRes.status !== 200) throw new Error(`Ticker ${tkRes.status}`);
      const tk = tkRes.data.result.list[0];
      const funding = parseFloat(tk.fundingRate);
      const vol24 = parseFloat(tk.volume24h) * parseFloat(tk.lastPrice);
      const lastPrice = parseFloat(tk.lastPrice);

      // OI change over window
      const oiStart = oiData[0]?.v || 0;
      const oiEnd   = oiData[oiData.length-1]?.v || 0;
      const oiChg   = oiStart ? (oiEnd-oiStart)/oiStart*100 : 0;

      // Stats bar
      const fundColor = funding >= 0 ? colors.up : colors.down;
      statsEl.innerHTML =
        badge('Last Price', '$'+fmtPrice(lastPrice)) +
        badge('Funding', (funding*100).toFixed(4)+'%', fundColor) +
        badge('24h Vol', '$'+fmtNum(vol24,1)) +
        badge('OI Change', (oiChg>=0?'+':'')+oiChg.toFixed(2)+'%', oiChg>=0?colors.up:colors.down);

      // Align data by timestamp (use OI timestamps as reference)
      const n = Math.min(candles.length, oiData.length);
      const prices = candles.slice(-n).map(c=>c.c);
      const ois    = oiData.slice(-n).map(d=>d.v);
      const times  = oiData.slice(-n).map(d=>d.t);
      const lsN    = Math.min(lsData.length, n);
      const lsSub  = lsData.slice(-lsN);

      // Divergence marks
      const diverg = detectDivergence(prices, ois);

      // Legend
      legendEl.innerHTML = `
        <span style="color:#f59e0b;">▲ Shorts building</span>
        <span style="opacity:0.5;">OI↑ Price↓ — new shorts entering</span>
        &nbsp;&nbsp;
        <span style="color:#22d3ee;">▲ Longs building</span>
        <span style="opacity:0.5;">OI↑ Price↑ — new longs entering</span>
      `;

      // ── Draw function (called on resize + hover) ────────────────────────
      function drawAll() {
        drawPrice(prices, times, diverg, ois);
        drawOI(ois, times, diverg);
        drawLS(lsSub);
      }

      // ── Price chart ────────────────────────────────────────────────────
      function drawPrice(prices, times, diverg, ois) {
        const { w, h } = sizeCanvas(cvPrice);
        const g = cvPrice.getContext('2d');
        g.clearRect(0,0,w,h);

        const PAD_L=60, PAD_R=14, PAD_T=28, PAD_B=22;
        const scale = buildScale(prices, h, PAD_T, PAD_B);
        drawGrid(g, w, h, scale, 4, PAD_L, PAD_R, PAD_T, PAD_B);
        drawTimeTicks(g, times, w, i => PAD_L + (i/(n-1||1))*(w-PAD_L-PAD_R), PAD_B, h);

        const toX = i => PAD_L + (i/(n-1||1))*(w-PAD_L-PAD_R);

        // Price area
        g.beginPath();
        prices.forEach((p,i) => i===0 ? g.moveTo(toX(i),scale.toY(p)) : g.lineTo(toX(i),scale.toY(p)));
        g.strokeStyle = colors.accent; g.lineWidth = 1.5; g.stroke();
        g.lineTo(toX(prices.length-1), h-PAD_B);
        g.lineTo(toX(0), h-PAD_B); g.closePath();
        const grad = g.createLinearGradient(0,PAD_T,0,h-PAD_B);
        grad.addColorStop(0, colors.accent+'55'); grad.addColorStop(1, colors.accent+'00');
        g.fillStyle = grad; g.fill();

        // Label
        g.fillStyle = colors.text; g.globalAlpha=0.45; g.font='10px system-ui'; g.textAlign='left';
        g.fillText('PRICE  (4h close)', PAD_L+2, 14); g.globalAlpha=1;

        // Divergence markers on price
        diverg.forEach((type, i) => {
          if (!type) return;
          const x = toX(i), y = scale.toY(prices[i]);
          const isShorts = type === 'shorts';
          const mc = isShorts ? '#f59e0b' : '#22d3ee';
          // draw triangle above/below bar
          g.beginPath();
          if (isShorts) {
            // triangle pointing up (bearish pressure — shorts building, price falling)
            g.moveTo(x, y-14); g.lineTo(x-5, y-6); g.lineTo(x+5, y-6);
          } else {
            // triangle pointing up in cyan (longs building, price rising)
            g.moveTo(x, y-14); g.lineTo(x-5, y-6); g.lineTo(x+5, y-6);
          }
          g.closePath(); g.fillStyle = mc; g.globalAlpha=0.85; g.fill(); g.globalAlpha=1;
        });

        // Hover crosshair
        if (hoverIdx !== null && hoverIdx < prices.length) {
          const x = toX(hoverIdx);
          g.beginPath(); g.moveTo(x,PAD_T); g.lineTo(x,h-PAD_B);
          g.strokeStyle = colors.text; g.globalAlpha=0.25; g.lineWidth=1; g.stroke(); g.globalAlpha=1;
          // Dot
          g.beginPath(); g.arc(x, scale.toY(prices[hoverIdx]), 4, 0, Math.PI*2);
          g.fillStyle = colors.accent; g.fill();
          const d = new Date(times[hoverIdx]*1000);
          tip.innerHTML = `
            <div style="font-weight:600;">${fmtPrice(prices[hoverIdx])}</div>
            <div style="opacity:0.6;">${d.getMonth()+1}/${d.getDate()} ${d.getHours().toString().padStart(2,'0')}:00</div>
          `;
        } else {
          tip.innerHTML = '';
        }
      }

      // ── OI chart ────────────────────────────────────────────────────────
      function drawOI(ois, times, diverg) {
        const { w, h } = sizeCanvas(cvOI);
        const g = cvOI.getContext('2d');
        g.clearRect(0,0,w,h);

        const PAD_L=60, PAD_R=14, PAD_T=22, PAD_B=18;
        const scale = buildScale(ois, h, PAD_T, PAD_B);
        drawGrid(g, w, h, scale, 3, PAD_L, PAD_R, PAD_T, PAD_B);

        const toX = i => PAD_L + (i/(n-1||1))*(w-PAD_L-PAD_R);
        const barW = Math.max(1, (w-PAD_L-PAD_R)/n - 1);

        ois.forEach((v,i) => {
          const x = toX(i) - barW/2;
          const y = scale.toY(v);
          const bh = (h-PAD_B) - y;
          const type = diverg[i];
          let col = dark ? '#8b5cf688' : '#7c3aed66';
          if (type === 'shorts') col = '#f59e0b99';
          if (type === 'longs')  col = '#22d3ee99';
          g.fillStyle = col;
          g.fillRect(x, y, barW, bh);
          // highlighted border
          if (type) {
            g.strokeStyle = type==='shorts'?'#f59e0b':'#22d3ee';
            g.lineWidth=1.5; g.strokeRect(x,y,barW,bh);
          }
        });

        // OI line
        g.beginPath();
        ois.forEach((v,i) => i===0 ? g.moveTo(toX(i),scale.toY(v)) : g.lineTo(toX(i),scale.toY(v)));
        g.strokeStyle = '#a78bfa'; g.lineWidth=1.5; g.stroke();

        g.fillStyle=colors.text; g.globalAlpha=0.45; g.font='10px system-ui'; g.textAlign='left';
        g.fillText('OPEN INTEREST', PAD_L+2, 14); g.globalAlpha=1;

        // Hover
        if (hoverIdx !== null && hoverIdx < ois.length) {
          const x = toX(hoverIdx);
          g.beginPath(); g.moveTo(x,PAD_T); g.lineTo(x,h-PAD_B);
          g.strokeStyle=colors.text; g.globalAlpha=0.25; g.lineWidth=1; g.stroke(); g.globalAlpha=1;
        }
      }

      // ── L/S Ratio chart ──────────────────────────────────────────────────
      function drawLS(lsData) {
        const { w, h } = sizeCanvas(cvLS);
        const g = cvLS.getContext('2d');
        g.clearRect(0,0,w,h);

        const PAD_L=60, PAD_R=14, PAD_T=22, PAD_B=18;
        const m = lsData.length;
        if (!m) {
          g.fillStyle=colors.text; g.globalAlpha=0.4; g.font='12px system-ui'; g.textAlign='center';
          g.fillText('No L/S ratio data', w/2, h/2); g.globalAlpha=1; return;
        }

        const toX = i => PAD_L + (i/(m-1||1))*(w-PAD_L-PAD_R);
        const barW = Math.max(1, (w-PAD_L-PAD_R)/m - 1);
        const plotH = h - PAD_T - PAD_B;

        // Draw stacked bars: buy=green bottom, sell=red top
        lsData.forEach((d,i) => {
          const x = toX(i) - barW/2;
          const buyH  = plotH * d.buy;
          const sellH = plotH * d.sell;
          // sell (top)
          g.fillStyle = dark ? colors.down+'bb' : colors.down+'99';
          g.fillRect(x, PAD_T, barW, sellH);
          // buy (bottom from bottom)
          g.fillStyle = dark ? colors.up+'bb' : colors.up+'99';
          g.fillRect(x, PAD_T+sellH, barW, buyH);
        });

        // 50% line
        g.beginPath(); g.moveTo(PAD_L, PAD_T+plotH*0.5); g.lineTo(w-PAD_R, PAD_T+plotH*0.5);
        g.strokeStyle=colors.text; g.lineWidth=1; g.globalAlpha=0.25; g.stroke(); g.globalAlpha=1;

        // Buy ratio line
        g.beginPath();
        lsData.forEach((d,i) => {
          const y = PAD_T + plotH*(1-d.buy);
          i===0 ? g.moveTo(toX(i),y) : g.lineTo(toX(i),y);
        });
        g.strokeStyle=colors.up; g.lineWidth=1.5; g.stroke();

        // Y axis ticks (0%, 50%, 100%)
        [0,0.5,1].forEach(f => {
          const v = f === 0 ? '0%' : f === 0.5 ? '50%' : '100%';
          const y = PAD_T + plotH*(1-f);
          g.fillStyle=colors.text; g.font='9px system-ui'; g.textAlign='left'; g.globalAlpha=0.45;
          g.fillText(v, 2, y+3); g.globalAlpha=1;
        });

        // Latest buy% label
        const last = lsData[lsData.length-1];
        g.fillStyle=colors.up; g.font='10px system-ui'; g.textAlign='right'; g.globalAlpha=0.9;
        g.fillText(`L ${(last.buy*100).toFixed(1)}%`, w-PAD_R-2, PAD_T+8); g.globalAlpha=1;
        g.fillStyle=colors.down; g.textAlign='right';
        g.fillText(`S ${(last.sell*100).toFixed(1)}%`, w-PAD_R-2, PAD_T+20);

        g.fillStyle=colors.text; g.globalAlpha=0.45; g.font='10px system-ui'; g.textAlign='left';
        g.fillText('LONG/SHORT RATIO', PAD_L+2, 14); g.globalAlpha=1;

        // Hover
        if (hoverIdx !== null && hoverIdx < m) {
          const x = toX(hoverIdx);
          g.beginPath(); g.moveTo(x,PAD_T); g.lineTo(x,h-PAD_B);
          g.strokeStyle=colors.text; g.globalAlpha=0.25; g.lineWidth=1; g.stroke(); g.globalAlpha=1;
        }
      }

      // ── Hover interaction (price canvas) ─────────────────────────────────
      function onMouseMove(e) {
        const rect = cvPrice.getBoundingClientRect();
        const PAD_L=60, PAD_R=14;
        const fx = (e.clientX - rect.left - PAD_L) / (rect.width - PAD_L - PAD_R);
        hoverIdx = Math.round(fx * (n-1));
        hoverIdx = Math.max(0, Math.min(n-1, hoverIdx));
        drawAll();
      }
      function onMouseLeave() { hoverIdx = null; drawAll(); }

      cvPrice.addEventListener('mousemove', onMouseMove);
      cvPrice.addEventListener('mouseleave', onMouseLeave);
      ctx.onCleanup(() => {
        cvPrice.removeEventListener('mousemove', onMouseMove);
        cvPrice.removeEventListener('mouseleave', onMouseLeave);
      });

      // ── Resize observer ───────────────────────────────────────────────────
      const ro = new ResizeObserver(() => drawAll());
      ro.observe(ctx.mount);
      ctx.onCleanup(() => ro.disconnect());

      drawAll();

    } catch(err) {
      statsEl.innerHTML = `<span style="color:${colors.down};font-size:13px;">Error: ${err.message}</span>`;
    }
  }

  // ── Symbol selector ────────────────────────────────────────────────────────
  ctx.mount.querySelector('#sym').addEventListener('change', e => {
    symbol = e.target.value;
    ctx.setState({ symbol });
    ctx.emit('symbol', symbol);
    load();
  });

  // ── Wire: react to symbol from other widgets ───────────────────────────────
  const offSym = ctx.on('symbol', s => {
    if (!s || s === symbol) return;
    const match = SYMBOLS.find(x => x === s.toUpperCase());
    if (!match) return;
    symbol = match;
    ctx.mount.querySelector('#sym').value = symbol;
    ctx.setState({ symbol });
    load();
  });
  ctx.onCleanup(offSym);

  await load();
}
