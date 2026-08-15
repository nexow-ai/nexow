
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Constants ────────────────────────────────────────────────────────────────
  const LITE = 'https://lite-api.jup.ag';
  const DATAPI = 'https://datapi.jup.ag';
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

  const DEFAULT_TOKENS = [
    { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL',  name: 'Solana',        logo: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png' },
    { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP',  name: 'Jupiter',       logo: 'https://static.jup.ag/jup/icon.png' },
    { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', name: 'Bonk',          logo: 'https://arweave.net/hQiPZOsRZXGXBJd_82PhVdlM_hACsT_q6wqwf5cSY7I' },
    { mint: USDC_MINT,                                      symbol: 'USDC', name: 'USD Coin',      logo: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/logo.png' },
    { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', symbol: 'USDT', name: 'Tether',         logo: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB/logo.png' },
  ];

  const INTERVALS = [
    { label: '1H', value: '1_HOUR',  limit: 48  },
    { label: '4H', value: '4_HOUR',  limit: 60  },
    { label: '1D', value: '1_DAY',   limit: 90  },
    { label: '1W', value: '1_WEEK',  limit: 52  },
  ];

  const QUOTE_AMOUNTS = [100, 1_000, 10_000, 100_000];

  // ── State ─────────────────────────────────────────────────────────────────────
  const saved = ctx.state;
  let tokens      = [...DEFAULT_TOKENS];
  let selectedMint = saved.selectedMint || tokens[0].mint;
  let interval    = INTERVALS.find(i => i.value === saved.interval) || INTERVALS[0];
  let prices      = {};   // mint -> { usdPrice, change24h }
  let candles     = [];
  let quotes      = {};   // amount -> { outAmount, priceImpactPct } | 'loading' | 'error'
  let priceTimer  = null;

  // Load custom tokens from store
  const storedItems = await ctx.store.list();
  for (const item of storedItems) {
    if (item.key.startsWith('token:')) {
      const t = item.value;
      if (t && t.mint && !tokens.find(x => x.mint === t.mint)) {
        tokens.push(t);
      }
    }
  }

  // ── DOM scaffold ─────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`;

  const root = document.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;padding:12px;gap:10px;box-sizing:border-box;';
  ctx.mount.appendChild(root);

  // Token bar
  const tokenBar = document.createElement('div');
  tokenBar.style.cssText = 'display:flex;gap:8px;overflow-x:auto;flex-wrap:nowrap;padding-bottom:4px;flex-shrink:0;align-items:center;';
  root.appendChild(tokenBar);

  // Main area (chart + swap quotes)
  const mainArea = document.createElement('div');
  mainArea.style.cssText = 'display:flex;gap:10px;flex:1;min-height:0;';
  root.appendChild(mainArea);

  // Chart panel
  const chartPanel = document.createElement('div');
  chartPanel.style.cssText = `flex:1;min-width:0;background:${dark?'#111':'#fafafa'};border-radius:10px;border:1px solid ${dark?'#2a2a2a':'#e5e5e5'};display:flex;flex-direction:column;padding:12px;`;
  mainArea.appendChild(chartPanel);

  const chartHeader = document.createElement('div');
  chartHeader.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;flex-shrink:0;';
  chartPanel.appendChild(chartHeader);

  const chartTitle = document.createElement('div');
  chartTitle.style.cssText = 'font-size:15px;font-weight:700;display:flex;align-items:center;gap:8px;';
  chartHeader.appendChild(chartTitle);

  const intervalBtns = document.createElement('div');
  intervalBtns.style.cssText = 'display:flex;gap:4px;';
  chartHeader.appendChild(intervalBtns);

  INTERVALS.forEach(iv => {
    const btn = document.createElement('button');
    btn.textContent = iv.label;
    btn.dataset.iv = iv.value;
    btn.style.cssText = `padding:3px 9px;border-radius:6px;border:none;cursor:pointer;font-size:12px;font-weight:600;transition:all 0.15s;background:${iv===interval?(colors.accent||'#7c3aed'):(dark?'#222':'#e8e8e8')};color:${iv===interval?'#fff':(colors.text)};`;
    btn.onclick = () => {
      interval = iv;
      ctx.setState({ interval: iv.value });
      document.querySelectorAll('[data-iv]').forEach(b => {
        const active = b.dataset.iv === iv.value;
        b.style.background = active ? (colors.accent||'#7c3aed') : (dark?'#222':'#e8e8e8');
        b.style.color = active ? '#fff' : colors.text;
      });
      fetchChart();
    };
    intervalBtns.appendChild(btn);
  });

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'flex:1;width:100%;min-height:0;';
  chartPanel.appendChild(canvas);

  // Swap quote panel
  const quotePanel = document.createElement('div');
  quotePanel.style.cssText = `width:220px;flex-shrink:0;background:${dark?'#111':'#fafafa'};border-radius:10px;border:1px solid ${dark?'#2a2a2a':'#e5e5e5'};display:flex;flex-direction:column;padding:12px;gap:8px;`;
  mainArea.appendChild(quotePanel);

  const quoteTitle = document.createElement('div');
  quoteTitle.style.cssText = 'font-size:13px;font-weight:700;color:' + colors.text;
  quoteTitle.textContent = 'Swap Quote vs USDC';
  quotePanel.appendChild(quoteTitle);

  const quoteSub = document.createElement('div');
  quoteSub.style.cssText = 'font-size:11px;color:#888;margin-top:-4px;';
  quoteSub.textContent = 'Est. price impact per trade size';
  quotePanel.appendChild(quoteSub);

  const quoteRows = document.createElement('div');
  quoteRows.style.cssText = 'display:flex;flex-direction:column;gap:6px;flex:1;';
  quotePanel.appendChild(quoteRows);

  // Add token input area
  const addArea = document.createElement('div');
  addArea.style.cssText = `background:${dark?'#111':'#fafafa'};border-radius:10px;border:1px solid ${dark?'#2a2a2a':'#e5e5e5'};padding:10px 12px;flex-shrink:0;display:flex;gap:8px;align-items:center;`;
  root.appendChild(addArea);

  const mintInput = document.createElement('input');
  mintInput.placeholder = 'Paste a token mint address to add…';
  mintInput.style.cssText = `flex:1;background:${dark?'#1a1a1a':'#f0f0f0'};border:1px solid ${dark?'#333':'#ddd'};border-radius:6px;padding:6px 10px;color:${colors.text};font-size:12px;outline:none;`;
  addArea.appendChild(mintInput);

  const addBtn = document.createElement('button');
  addBtn.textContent = 'Add';
  addBtn.style.cssText = `padding:6px 14px;border-radius:6px;border:none;cursor:pointer;background:${colors.accent||'#7c3aed'};color:#fff;font-size:12px;font-weight:600;white-space:nowrap;`;
  addArea.appendChild(addBtn);

  const addStatus = document.createElement('div');
  addStatus.style.cssText = 'font-size:11px;color:#888;min-width:80px;';
  addArea.appendChild(addStatus);

  // ── Helpers ──────────────────────────────────────────────────────────────────
  function fmtPrice(p) {
    if (p === undefined || p === null) return '—';
    if (p < 0.0001) return '$' + p.toExponential(3);
    if (p < 1)      return '$' + p.toFixed(6);
    if (p < 100)    return '$' + p.toFixed(4);
    return '$' + p.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  function fmtChange(c) {
    if (c === undefined || c === null) return '';
    const sign = c >= 0 ? '+' : '';
    return sign + c.toFixed(2) + '%';
  }

  function fmtImpact(pct) {
    if (pct === undefined || pct === null) return '—';
    const v = Math.abs(pct * 100);
    const color = v < 0.1 ? '#22c55e' : v < 0.5 ? '#f59e0b' : '#ef4444';
    return { text: (pct < 0 ? '' : '') + (pct * 100).toFixed(3) + '%', color };
  }

  function fmtAmount(n) {
    if (n >= 1_000_000) return '$' + (n/1_000_000).toFixed(1) + 'M';
    if (n >= 1_000)     return '$' + (n/1_000).toFixed(0) + 'k';
    return '$' + n;
  }

  function currentToken() { return tokens.find(t => t.mint === selectedMint) || tokens[0]; }

  // ── Token cards ───────────────────────────────────────────────────────────────
  function renderTokenBar() {
    tokenBar.innerHTML = '';
    tokens.forEach(tok => {
      const card = document.createElement('div');
      const active = tok.mint === selectedMint;
      card.style.cssText = `flex-shrink:0;cursor:pointer;border-radius:10px;border:2px solid ${active?(colors.accent||'#7c3aed'):(dark?'#2a2a2a':'#e0e0e0')};background:${active?(dark?'#1e1440':'#f0ebff'):(dark?'#161616':'#fff')};padding:8px 12px;display:flex;flex-direction:column;gap:3px;min-width:100px;transition:all 0.15s;`;

      const topRow = document.createElement('div');
      topRow.style.cssText = 'display:flex;align-items:center;gap:6px;';

      const img = document.createElement('img');
      img.src = ctx.image(tok.logo || '');
      img.style.cssText = 'width:20px;height:20px;border-radius:50%;object-fit:cover;';
      img.onerror = () => { img.style.display='none'; };

      const sym = document.createElement('span');
      sym.style.cssText = 'font-size:13px;font-weight:700;';
      sym.textContent = tok.symbol;

      topRow.appendChild(img);
      topRow.appendChild(sym);

      const priceEl = document.createElement('div');
      priceEl.id = 'price-' + tok.mint.slice(0,8);
      priceEl.style.cssText = 'font-size:12px;font-weight:600;';
      priceEl.textContent = prices[tok.mint]?.usdPrice ? fmtPrice(prices[tok.mint].usdPrice) : '…';

      const changeEl = document.createElement('div');
      changeEl.id = 'change-' + tok.mint.slice(0,8);
      const ch = prices[tok.mint]?.change24h;
      changeEl.style.cssText = `font-size:11px;font-weight:600;color:${ch===undefined?'#888':ch>=0?'#22c55e':'#ef4444'};`;
      changeEl.textContent = ch !== undefined ? fmtChange(ch) : '';

      card.appendChild(topRow);
      card.appendChild(priceEl);
      card.appendChild(changeEl);

      card.onclick = () => {
        selectedMint = tok.mint;
        ctx.setState({ selectedMint });
        ctx.emit('symbol', tok.mint);
        renderTokenBar();
        fetchChart();
        fetchQuotes();
        updateChartTitle();
      };

      tokenBar.appendChild(card);
    });
  }

  function updatePriceCards() {
    tokens.forEach(tok => {
      const pe = document.getElementById('price-' + tok.mint.slice(0,8));
      const ce = document.getElementById('change-' + tok.mint.slice(0,8));
      if (pe) pe.textContent = prices[tok.mint]?.usdPrice ? fmtPrice(prices[tok.mint].usdPrice) : '…';
      if (ce) {
        const ch = prices[tok.mint]?.change24h;
        ce.textContent = ch !== undefined ? fmtChange(ch) : '';
        ce.style.color = ch === undefined ? '#888' : ch >= 0 ? '#22c55e' : '#ef4444';
      }
    });
  }

  function updateChartTitle() {
    const tok = currentToken();
    chartTitle.innerHTML = '';
    const img = document.createElement('img');
    img.src = ctx.image(tok.logo || '');
    img.style.cssText = 'width:18px;height:18px;border-radius:50%;';
    img.onerror = () => img.style.display='none';
    const label = document.createElement('span');
    label.textContent = tok.symbol + ' / USD';
    chartTitle.appendChild(img);
    chartTitle.appendChild(label);
  }

  // ── Fetch prices ─────────────────────────────────────────────────────────────
  async function fetchPrices() {
    const mints = tokens.map(t => t.mint).join(',');
    const res = await ctx.data.http({ url: `${LITE}/price/v3?ids=${mints}`, cacheSeconds: 20 });
    if (res.status !== 200) return;
    const data = res.data || {};
    // Also fetch 24h change via datapi charts (1d, 2 candles)
    const now = Date.now();
    for (const tok of tokens) {
      const raw = data[tok.mint];
      if (!raw) continue;
      const prev = prices[tok.mint] || {};
      prices[tok.mint] = { ...prev, usdPrice: raw.usdPrice };
    }
    // Fetch 24h change from daily chart for selected only (best-effort all)
    fetchChanges();
    updatePriceCards();
  }

  async function fetchChanges() {
    const now = Date.now();
    await Promise.allSettled(tokens.map(async tok => {
      const url = `${DATAPI}/v2/charts/${tok.mint}?interval=1_DAY&to=${now}&candles=2&type=price`;
      const r = await ctx.data.http({ url, cacheSeconds: 60 });
      if (r.status !== 200) return;
      const cs = r.data?.candles;
      if (!cs || cs.length < 2) return;
      const prev = cs[0].close;
      const curr = cs[cs.length-1].close;
      if (prev && curr) {
        prices[tok.mint] = { ...(prices[tok.mint]||{}), change24h: (curr - prev) / prev * 100 };
      }
    }));
    updatePriceCards();
  }

  // ── Fetch chart ───────────────────────────────────────────────────────────────
  async function fetchChart() {
    candles = [];
    drawChart('loading');
    const tok = currentToken();
    updateChartTitle();
    const now = Date.now();
    const url = `${DATAPI}/v2/charts/${tok.mint}?interval=${interval.value}&to=${now}&candles=${interval.limit}&type=price`;
    const res = await ctx.data.http({ url, cacheSeconds: 30 });
    if (res.status !== 200) { drawChart('error', 'Failed to load chart'); return; }
    candles = (res.data?.candles || []).filter(c => c.close > 0);
    if (!candles.length) { drawChart('error', 'No chart data'); return; }
    drawChart();
  }

  // ── Draw chart ────────────────────────────────────────────────────────────────
  function drawChart(state, msg) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const W = rect.width || 400, H = rect.height || 200;
    canvas.width = W * dpr; canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);

    if (state === 'loading') {
      g.fillStyle = '#888'; g.font = '13px system-ui'; g.textAlign = 'center';
      g.fillText('Loading chart…', W/2, H/2);
      return;
    }
    if (state === 'error') {
      g.fillStyle = '#ef4444'; g.font = '13px system-ui'; g.textAlign = 'center';
      g.fillText(msg || 'Error', W/2, H/2);
      return;
    }
    if (!candles.length) return;

    const pad = { top: 16, right: 60, bottom: 28, left: 10 };
    const cw = W - pad.left - pad.right;
    const ch = H - pad.top - pad.bottom;

    const closes = candles.map(c => c.close);
    const minP = Math.min(...closes);
    const maxP = Math.max(...closes);
    const range = maxP - minP || 1;

    const toX = i => pad.left + (i / (candles.length - 1)) * cw;
    const toY = p => pad.top + (1 - (p - minP) / range) * ch;

    // Gradient fill
    const grad = g.createLinearGradient(0, pad.top, 0, H - pad.bottom);
    const isUp = closes[closes.length-1] >= closes[0];
    const baseColor = isUp ? '34,197,94' : '239,68,68';
    grad.addColorStop(0, `rgba(${baseColor},0.35)`);
    grad.addColorStop(1, `rgba(${baseColor},0.01)`);

    g.beginPath();
    candles.forEach((c, i) => {
      const x = toX(i), y = toY(c.close);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.lineTo(toX(candles.length-1), H - pad.bottom);
    g.lineTo(toX(0), H - pad.bottom);
    g.closePath();
    g.fillStyle = grad;
    g.fill();

    // Line
    g.beginPath();
    candles.forEach((c, i) => {
      const x = toX(i), y = toY(c.close);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.strokeStyle = isUp ? '#22c55e' : '#ef4444';
    g.lineWidth = 2;
    g.stroke();

    // Price labels on right axis
    g.fillStyle = '#888'; g.font = '10px system-ui'; g.textAlign = 'left';
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const p = minP + (range * i / steps);
      const y = toY(p);
      g.fillText(fmtPrice(p).replace('$','$'), W - pad.right + 4, y + 3);
      g.strokeStyle = dark ? '#1f1f1f' : '#f0f0f0';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(pad.left, y); g.lineTo(W - pad.right, y); g.stroke();
    }

    // Time labels
    g.fillStyle = '#888'; g.font = '10px system-ui'; g.textAlign = 'center';
    const timeSteps = Math.min(6, candles.length);
    for (let i = 0; i < timeSteps; i++) {
      const idx = Math.round(i * (candles.length - 1) / (timeSteps - 1));
      const c = candles[idx];
      const d = new Date(c.time * 1000);
      const label = interval.value.includes('DAY') || interval.value.includes('WEEK')
        ? d.toLocaleDateString('en-US', { month:'short', day:'numeric' })
        : d.toLocaleTimeString('en-US', { hour:'2-digit', minute:'2-digit' });
      g.fillText(label, toX(idx), H - pad.bottom + 14);
    }

    // Current price pill
    const lastClose = closes[closes.length-1];
    const pillY = toY(lastClose);
    const pillText = fmtPrice(lastClose);
    g.font = 'bold 11px system-ui';
    const tw = g.measureText(pillText).width + 12;
    const pillX = W - pad.right + 2;
    g.fillStyle = isUp ? '#22c55e' : '#ef4444';
    g.beginPath();
    g.roundRect(pillX, pillY - 9, tw, 18, 4);
    g.fill();
    g.fillStyle = '#fff';
    g.textAlign = 'left';
    g.fillText(pillText, pillX + 6, pillY + 4);
  }

  // ── Fetch swap quotes ─────────────────────────────────────────────────────────
  async function fetchQuotes() {
    const tok = currentToken();
    quoteTitle.textContent = `${tok.symbol} → USDC Quotes`;
    quoteRows.innerHTML = '';

    // If selected IS USDC, swap direction
    const inputMint  = tok.mint === USDC_MINT ? USDC_MINT : tok.mint;
    const outputMint = tok.mint === USDC_MINT ? 'So11111111111111111111111111111111111111112' : USDC_MINT;

    // Show loading rows
    QUOTE_AMOUNTS.forEach(amt => {
      const row = makeQuoteRow(fmtAmount(amt), null, null, 'loading');
      row.id = 'qr-' + amt;
      quoteRows.appendChild(row);
    });

    // Get current price to calculate input amount in tokens
    const price = prices[tok.mint]?.usdPrice;

    await Promise.allSettled(QUOTE_AMOUNTS.map(async usdAmt => {
      const row = document.getElementById('qr-' + usdAmt);
      try {
        // Calculate token amount for this USD value
        let inputAmount;
        if (tok.mint === USDC_MINT) {
          inputAmount = Math.round(usdAmt * 1_000_000); // USDC has 6 decimals
        } else if (!price || price === 0) {
          updateQuoteRow(row, fmtAmount(usdAmt), null, null, 'error');
          return;
        } else {
          // SOL/most tokens: 9 decimals, BONK: 5, USDT: 6
          const decimals = tok.symbol === 'BONK' ? 5 : tok.symbol === 'USDT' ? 6 : 9;
          inputAmount = Math.round((usdAmt / price) * Math.pow(10, decimals));
        }

        const url = `${LITE}/ultra/v1/order?inputMint=${inputMint}&outputMint=${outputMint}&amount=${inputAmount}&slippageBps=50`;
        const res = await ctx.data.http({ url });
        if (res.status !== 200) {
          updateQuoteRow(row, fmtAmount(usdAmt), null, null, 'error');
          return;
        }
        const d = res.data;
        const impact = d?.priceImpactPct ?? d?.swapInfo?.priceImpactPct ?? null;
        const outDecimals = 6; // USDC
        const outAmt = d?.outAmount ? (d.outAmount / Math.pow(10, outDecimals)) : null;
        updateQuoteRow(row, fmtAmount(usdAmt), outAmt, impact, 'ok');
      } catch(e) {
        updateQuoteRow(row, fmtAmount(usdAmt), null, null, 'error');
      }
    }));
  }

  function makeQuoteRow(amtLabel, outAmt, impact, state) {
    const row = document.createElement('div');
    row.style.cssText = `border-radius:8px;background:${dark?'#1a1a1a':'#f5f5f5'};padding:8px 10px;display:flex;flex-direction:column;gap:3px;`;

    const top = document.createElement('div');
    top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;';

    const lbl = document.createElement('span');
    lbl.style.cssText = 'font-size:12px;font-weight:700;color:' + colors.text;
    lbl.textContent = amtLabel;

    const impactEl = document.createElement('span');
    impactEl.className = 'impact';
    impactEl.style.cssText = 'font-size:12px;font-weight:700;';
    if (state === 'loading') { impactEl.textContent = '…'; impactEl.style.color = '#888'; }
    else if (state === 'error') { impactEl.textContent = 'err'; impactEl.style.color = '#ef4444'; }
    else if (impact !== null) {
      const { text, color } = fmtImpact(Number(impact));
      impactEl.textContent = text;
      impactEl.style.color = color;
    }

    top.appendChild(lbl);
    top.appendChild(impactEl);

    const outEl = document.createElement('div');
    outEl.className = 'out';
    outEl.style.cssText = 'font-size:11px;color:#888;';
    if (state === 'loading') outEl.textContent = 'fetching…';
    else if (state === 'error') outEl.textContent = 'quote failed';
    else if (outAmt !== null) outEl.textContent = `≈ $${outAmt.toLocaleString('en-US', { maximumFractionDigits: 2 })} out`;

    row.appendChild(top);
    row.appendChild(outEl);
    return row;
  }

  function updateQuoteRow(row, amtLabel, outAmt, impact, state) {
    if (!row) return;
    row.innerHTML = '';
    const fresh = makeQuoteRow(amtLabel, outAmt, impact, state);
    while (fresh.firstChild) row.appendChild(fresh.firstChild);
  }

  // ── Add custom token ──────────────────────────────────────────────────────────
  async function addCustomToken(mint) {
    mint = mint.trim();
    if (!mint) return;
    if (tokens.find(t => t.mint === mint)) {
      addStatus.textContent = 'Already added';
      addStatus.style.color = '#f59e0b';
      return;
    }
    // Basic base58 length check
    if (mint.length < 32 || mint.length > 44) {
      addStatus.textContent = 'Invalid address';
      addStatus.style.color = '#ef4444';
      return;
    }
    addStatus.textContent = 'Resolving…';
    addStatus.style.color = '#888';
    addBtn.disabled = true;

    try {
      // Fetch token metadata
      const res = await ctx.data.http({ url: `${LITE}/tokens/v2/search?query=${mint}` });
      if (res.status !== 200) throw new Error('Metadata fetch failed');
      const list = res.data;
      // find exact mint match
      const meta = Array.isArray(list) ? list.find(t => t.address === mint) : null;

      const tok = {
        mint,
        symbol: meta?.symbol || mint.slice(0,6) + '…',
        name:   meta?.name   || 'Unknown',
        logo:   meta?.logoURI || meta?.icon || '',
      };

      tokens.push(tok);
      await ctx.store.put('token:' + mint, tok);

      addStatus.textContent = `Added ${tok.symbol}`;
      addStatus.style.color = '#22c55e';
      mintInput.value = '';

      // Fetch price for new token
      const priceRes = await ctx.data.http({ url: `${LITE}/price/v3?ids=${mint}`, cacheSeconds: 20 });
      if (priceRes.status === 200 && priceRes.data?.[mint]) {
        prices[mint] = { usdPrice: priceRes.data[mint].usdPrice };
      }

      renderTokenBar();
      setTimeout(() => { addStatus.textContent = ''; }, 3000);
    } catch(e) {
      addStatus.textContent = 'Not found';
      addStatus.style.color = '#ef4444';
    } finally {
      addBtn.disabled = false;
    }
  }

  addBtn.onclick = () => addCustomToken(mintInput.value);
  mintInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addCustomToken(mintInput.value); }});

  // ── Resize observer ───────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => { if (candles.length) drawChart(); });
  ro.observe(canvas);
  ctx.onCleanup(() => ro.disconnect());

  // ── Init ──────────────────────────────────────────────────────────────────────
  updateChartTitle();
  renderTokenBar();
  drawChart('loading');
  quoteTitle.textContent = `${currentToken().symbol} → USDC Quotes`;
  QUOTE_AMOUNTS.forEach(amt => {
    const row = makeQuoteRow(fmtAmount(amt), null, null, 'loading');
    row.id = 'qr-' + amt;
    quoteRows.appendChild(row);
  });

  await fetchPrices();
  renderTokenBar();
  await Promise.all([fetchChart(), fetchQuotes()]);

  // Poll prices every 20s
  priceTimer = setInterval(async () => {
    await fetchPrices();
    updatePriceCards();
  }, 20_000);
  ctx.onCleanup(() => clearInterval(priceTimer));
}
