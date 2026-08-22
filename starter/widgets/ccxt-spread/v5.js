
export async function render(ctx) {
  // ── Persist pair ──────────────────────────────────────────────────────────
  let base  = (ctx.state.base  || 'BTC').toUpperCase()
  let quote = (ctx.state.quote || 'USDT').toUpperCase()

  // ── Interval state ────────────────────────────────────────────────────────
  let paused    = ctx.state.paused ?? false
  let intervalS = ctx.state.intervalS ?? 30
  let timer     = null
  let countdown = intervalS

  // ── Theme ─────────────────────────────────────────────────────────────────
  const T = () => ctx.theme.colors
  const isDark = () => ctx.theme.dark

  // ── Venue symbol formatters ───────────────────────────────────────────────
  const VENUES = [
    {
      id: 'kraken',
      label: 'Kraken',
      sym: (b, q) => `${b}${q}`,
      fetch: async (b, q) => {
        const sym = `${b}${q}`
        const r = await ctx.data.http({ url: `https://api.kraken.com/0/public/Ticker?pair=${sym}`, cacheSeconds: 5 })
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
        const d = r.data
        if (d.error && d.error.length) throw new Error(d.error[0])
        const key = Object.keys(d.result)[0]
        return parseFloat(d.result[key].c[0])
      }
    },
    {
      id: 'okx',
      label: 'OKX',
      sym: (b, q) => `${b}-${q}`,
      fetch: async (b, q) => {
        const sym = `${b}-${q}`
        const r = await ctx.data.http({ url: `https://www.okx.com/api/v5/market/ticker?instId=${sym}`, cacheSeconds: 5 })
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
        const d = r.data
        if (d.code && d.code !== '0') throw new Error(d.msg || `Code ${d.code}`)
        if (!d.data || !d.data[0]) throw new Error('Pair not listed')
        return parseFloat(d.data[0].last)
      }
    },
    {
      id: 'kucoin',
      label: 'KuCoin',
      sym: (b, q) => `${b}-${q}`,
      fetch: async (b, q) => {
        const sym = `${b}-${q}`
        const r = await ctx.data.http({ url: `https://api.kucoin.com/api/v1/market/orderbook/level1?symbol=${sym}`, cacheSeconds: 5 })
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
        const d = r.data
        if (d.code && d.code !== '200000') throw new Error(d.msg || `Code ${d.code}`)
        if (!d.data || !d.data.price) throw new Error('Pair not listed')
        return parseFloat(d.data.price)
      }
    },
    {
      id: 'bybit',
      label: 'Bybit',
      sym: (b, q) => `${b}${q}`,
      fetch: async (b, q) => {
        const sym = `${b}${q}`
        const r = await ctx.data.http({ url: `https://api.bybit.com/v5/market/tickers?category=spot&symbol=${sym}`, cacheSeconds: 5 })
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`)
        const d = r.data
        if (d.retCode && d.retCode !== 0) throw new Error(d.retMsg || `Code ${d.retCode}`)
        if (!d.result || !d.result.list || !d.result.list[0]) throw new Error('Pair not listed')
        return parseFloat(d.result.list[0].lastPrice)
      }
    }
  ]

  // ── DOM ───────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = ''
  const root = document.createElement('div')
  root.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${T().background};
    color: ${T().text};
    height: 100%;
    display: flex;
    flex-direction: column;
    padding: 12px;
    box-sizing: border-box;
    overflow: hidden;
  `
  ctx.mount.appendChild(root)

  // ── Header row ────────────────────────────────────────────────────────────
  const header = document.createElement('div')
  header.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;'
  root.appendChild(header)

  const titleEl = document.createElement('div')
  titleEl.style.cssText = `font-size:15px;font-weight:700;color:${T().text};flex:1;min-width:100px;`
  header.appendChild(titleEl)

  // pair input
  const pairWrap = document.createElement('div')
  pairWrap.style.cssText = 'display:flex;gap:4px;align-items:center;'
  const mkInput = (val, w) => {
    const el = document.createElement('input')
    el.value = val
    el.style.cssText = `
      width:${w}px;padding:4px 6px;border-radius:5px;border:1px solid ${isDark()?'#444':'#ccc'};
      background:${isDark()?'#2a2a2a':'#f5f5f5'};color:${T().text};
      font-size:13px;font-weight:600;text-transform:uppercase;outline:none;text-align:center;
    `
    return el
  }
  const baseIn  = mkInput(base,  52)
  const slashEl = document.createElement('span')
  slashEl.textContent = '/'
  slashEl.style.cssText = `font-size:14px;font-weight:700;color:${T().text};`
  const quoteIn = mkInput(quote, 52)
  const goBtn   = document.createElement('button')
  goBtn.textContent = 'Go'
  goBtn.style.cssText = `
    padding:4px 10px;border-radius:5px;border:none;cursor:pointer;
    background:${T().accent};color:#fff;font-size:12px;font-weight:600;
  `
  pairWrap.append(baseIn, slashEl, quoteIn, goBtn)
  header.appendChild(pairWrap)

  // interval controls
  const ctrlWrap = document.createElement('div')
  ctrlWrap.style.cssText = 'display:flex;gap:6px;align-items:center;'

  const intSel = document.createElement('select')
  intSel.style.cssText = `
    padding:4px 6px;border-radius:5px;border:1px solid ${isDark()?'#444':'#ccc'};
    background:${isDark()?'#2a2a2a':'#f5f5f5'};color:${T().text};font-size:12px;cursor:pointer;
  `
  [[10,'10s'],[15,'15s'],[30,'30s'],[60,'1m'],[120,'2m']].forEach(([v, label]) => {
    const o = document.createElement('option')
    o.value = v; o.textContent = label
    if (v === intervalS) o.selected = true
    intSel.appendChild(o)
  })

  const pauseBtn = document.createElement('button')
  const countEl  = document.createElement('span')
  countEl.style.cssText = `font-size:11px;color:${isDark()?'#888':'#999'};min-width:28px;text-align:right;`

  const setPauseBtnStyle = () => {
    pauseBtn.textContent = paused ? '▶' : '⏸'
    pauseBtn.style.cssText = `
      padding:4px 8px;border-radius:5px;border:none;cursor:pointer;
      background:${paused ? T().accent : (isDark()?'#333':'#e0e0e0')};
      color:${paused ? '#fff' : T().text};font-size:12px;
    `
  }
  setPauseBtnStyle()

  ctrlWrap.append(intSel, pauseBtn, countEl)
  header.appendChild(ctrlWrap)

  // ── Venue legend / status row ─────────────────────────────────────────────
  const legendRow = document.createElement('div')
  legendRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;'
  root.appendChild(legendRow)

  // ── Table ─────────────────────────────────────────────────────────────────
  const tableWrap = document.createElement('div')
  tableWrap.style.cssText = 'overflow:auto;flex:1;'
  root.appendChild(tableWrap)

  const table = document.createElement('table')
  table.style.cssText = 'width:100%;border-collapse:collapse;font-size:13px;'
  tableWrap.appendChild(table)

  const thead = document.createElement('thead')
  const thRow = document.createElement('tr')
  const thStyle = `padding:6px 10px;text-align:left;font-size:11px;font-weight:600;
    text-transform:uppercase;letter-spacing:.5px;color:${isDark()?'#888':'#999'};
    border-bottom:1px solid ${isDark()?'#333':'#e0e0e0'};white-space:nowrap;`
  ;['Rank','Venue','Symbol','Last Price','vs Median (bps)','Gap to Cheapest'].forEach((h, i) => {
    const th = document.createElement('th')
    th.textContent = h
    th.style.cssText = thStyle + (i >= 4 ? 'text-align:right;' : '')
    thRow.appendChild(th)
  })
  thead.appendChild(thRow)
  table.appendChild(thead)

  const tbody = document.createElement('tbody')
  table.appendChild(tbody)

  // ── Status bar ────────────────────────────────────────────────────────────
  const statusBar = document.createElement('div')
  statusBar.style.cssText = `margin-top:8px;font-size:11px;color:${isDark()?'#666':'#aaa'};text-align:right;`
  root.appendChild(statusBar)

  // ── Render helpers ────────────────────────────────────────────────────────
  const fmt = (n, dp = 2) => n.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp })
  const fmtPrice = (n) => {
    if (n >= 1000) return fmt(n, 2)
    if (n >= 1)    return fmt(n, 4)
    return fmt(n, 6)
  }

  const median = arr => {
    const s = [...arr].sort((a, b) => a - b)
    const m = Math.floor(s.length / 2)
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
  }

  let lastResults = []

  function renderTable(results) {
    lastResults = results

    // update title
    titleEl.textContent = `${base}/${quote} · Cross-Exchange Prices`

    // legend
    legendRow.innerHTML = ''
    VENUES.forEach(v => {
      const res = results.find(r => r.id === v.id)
      const pill = document.createElement('div')
      const ok = res && !res.error
      pill.style.cssText = `
        display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:12px;
        font-size:11px;font-weight:600;
        background:${ok ? (isDark()?'#1a3a2a':'#e8f5e9') : (isDark()?'#2a2a2a':'#f5f5f5')};
        color:${ok ? (isDark()?'#4caf80':'#2e7d32') : (isDark()?'#555':'#bbb')};
        border:1px solid ${ok ? (isDark()?'#2e5a3a':'#c8e6c9') : (isDark()?'#333':'#e0e0e0')};
      `
      const dot = document.createElement('span')
      dot.style.cssText = `width:6px;height:6px;border-radius:50%;background:${ok?(isDark()?'#4caf80':'#43a047'):(isDark()?'#555':'#ccc')};`
      const symSpan = document.createElement('span')
      symSpan.style.textDecoration = ok ? 'none' : 'line-through'
      symSpan.textContent = v.sym(base, quote)
      const lblSpan = document.createElement('span')
      lblSpan.textContent = v.label
      pill.append(dot, lblSpan, symSpan)
      if (!ok && res) {
        pill.title = res.error
        const err = document.createElement('span')
        err.style.cssText = `font-weight:400;font-size:10px;color:${isDark()?'#666':'#aaa'};`
        err.textContent = ` · ${truncateErr(res.error)}`
        pill.appendChild(err)
      }
      legendRow.appendChild(pill)
    })

    // compute
    const live = results.filter(r => !r.error)
    if (live.length < 2) {
      tbody.innerHTML = `<tr><td colspan="6" style="padding:24px;text-align:center;color:${isDark()?'#666':'#aaa'};">
        ${live.length < 1 ? 'No venues responding — check pair or try again.' : 'Need at least 2 venues for comparison.'}
      </td></tr>`
      return
    }

    const prices  = live.map(r => r.price)
    const med     = median(prices)
    const minP    = Math.min(...prices)
    const maxP    = Math.max(...prices)
    const spread  = ((maxP - minP) / med) * 10000

    // sort by price ascending (cheapest first)
    const sorted = [...live].sort((a, b) => a.price - b.price)

    tbody.innerHTML = ''
    sorted.forEach((r, idx) => {
      const isLowest  = idx === 0
      const isHighest = idx === sorted.length - 1
      const bps       = ((r.price - med) / med) * 10000
      const gapToBot  = r.price - minP           // quote currency
      const gapBps    = ((r.price - minP) / med) * 10000

      const tr = document.createElement('tr')
      const rowBg = isLowest
        ? (isDark() ? 'rgba(76,175,80,0.08)' : 'rgba(76,175,80,0.06)')
        : isHighest
        ? (isDark() ? 'rgba(244,67,54,0.08)' : 'rgba(244,67,54,0.06)')
        : 'transparent'
      tr.style.cssText = `background:${rowBg};border-bottom:1px solid ${isDark()?'#222':'#f0f0f0'};`

      const td = (content, align = 'left', extra = '') => {
        const el = document.createElement('td')
        el.style.cssText = `padding:8px 10px;text-align:${align};vertical-align:middle;${extra}`
        el.innerHTML = content
        return el
      }

      // rank
      let rankBadge = `<span style="font-size:12px;color:${isDark()?'#555':'#bbb'};">#${idx+1}</span>`
      if (isLowest)  rankBadge = `<span style="font-size:11px;padding:2px 6px;border-radius:10px;background:${isDark()?'#1b3a1e':'#e8f5e9'};color:${isDark()?'#4caf80':'#2e7d32'};font-weight:700;">LOWEST</span>`
      if (isHighest && sorted.length > 1) rankBadge = `<span style="font-size:11px;padding:2px 6px;border-radius:10px;background:${isDark()?'#3a1b1b':'#fce4ec'};color:${isDark()?'#f44336':'#c62828'};font-weight:700;">HIGHEST</span>`

      // venue
      const venueInfo = VENUES.find(v => v.id === r.id)

      // bps bar
      const absBps = Math.abs(bps)
      const maxAbsBps = Math.max(...live.map(x => Math.abs(((x.price - med) / med) * 10000)), 1)
      const barW = Math.round((absBps / maxAbsBps) * 40)
      const barColor = bps > 0
        ? (isDark() ? '#f44336' : '#e53935')
        : bps < 0
        ? (isDark() ? '#4caf80' : '#43a047')
        : (isDark() ? '#666' : '#bbb')
      const bpsBar = `<span style="display:inline-block;width:${barW}px;height:8px;background:${barColor};border-radius:2px;margin-left:4px;vertical-align:middle;opacity:.7;"></span>`
      const bpsSign = bps >= 0 ? '+' : ''
      const bpsColor = bps > 0 ? (isDark()?'#f44336':'#e53935') : bps < 0 ? (isDark()?'#4caf80':'#43a047') : (isDark()?'#888':'#999')

      // gap to cheapest
      let gapCell = '—'
      if (!isLowest) {
        gapCell = `<span style="font-weight:600;color:${isDark()?'#f44336':'#e53935'};">+${fmtPrice(gapToBot)} ${quote}</span>
          <span style="font-size:11px;color:${isDark()?'#888':'#aaa'};margin-left:4px;">(+${fmt(gapBps, 1)} bps)</span>`
      } else {
        gapCell = `<span style="color:${isDark()?'#4caf80':'#2e7d32'};font-size:11px;">— cheapest</span>`
      }

      tr.appendChild(td(rankBadge))
      tr.appendChild(td(`<span style="font-weight:700;">${venueInfo.label}</span>`))
      tr.appendChild(td(`<span style="font-family:monospace;font-size:12px;color:${isDark()?'#888':'#999'};">${r.sym}</span>`))
      tr.appendChild(td(`<span style="font-weight:700;font-size:14px;">${fmtPrice(r.price)}</span> <span style="font-size:11px;color:${isDark()?'#666':'#bbb'};">${quote}</span>`))
      tr.appendChild(td(`<span style="color:${bpsColor};font-weight:600;">${bpsSign}${fmt(bps, 2)}</span>${bpsBar}`, 'right'))
      tr.appendChild(td(gapCell, 'right'))

      tbody.appendChild(tr)
    })

    // separator + spread summary
    const sumRow = document.createElement('tr')
    sumRow.style.cssText = `background:${isDark()?'#1a1a1a':'#fafafa'};border-top:2px solid ${isDark()?'#333':'#e0e0e0'};`
    const sumTd = document.createElement('td')
    sumTd.colSpan = 6
    sumTd.style.cssText = 'padding:7px 10px;text-align:right;'
    sumTd.innerHTML = `
      <span style="font-size:12px;color:${isDark()?'#888':'#999'};">
        ${live.length}/${VENUES.length} venues live ·
        Median <b style="color:${T().text};">${fmtPrice(med)} ${quote}</b> ·
        Spread <b style="color:${isDark()?'#f9a825':'#f57f17'};">${fmt(spread, 1)} bps</b>
        (<b style="color:${isDark()?'#f9a825':'#f57f17'};">${fmtPrice(maxP - minP)} ${quote}</b>)
      </span>
    `
    sumRow.appendChild(sumTd)
    tbody.appendChild(sumRow)

    statusBar.textContent = `Last updated ${new Date().toLocaleTimeString()}`
  }

  function truncateErr(msg) {
    if (!msg) return 'unknown'
    return msg.length > 40 ? msg.slice(0, 37) + '…' : msg
  }

  // ── Fetch all venues ──────────────────────────────────────────────────────
  async function fetchAll() {
    const results = await Promise.all(
      VENUES.map(async v => {
        try {
          const price = await v.fetch(base, quote)
          return { id: v.id, sym: v.sym(base, quote), price, error: null }
        } catch (e) {
          return { id: v.id, sym: v.sym(base, quote), price: null, error: e.message || 'Unknown error' }
        }
      })
    )
    renderTable(results)
  }

  // ── Timer logic ───────────────────────────────────────────────────────────
  function startTimer() {
    stopTimer()
    if (paused) return
    countdown = intervalS
    countEl.textContent = `${countdown}s`
    timer = setInterval(() => {
      if (paused) return
      countdown--
      countEl.textContent = `${countdown}s`
      if (countdown <= 0) {
        countdown = intervalS
        fetchAll()
      }
    }, 1000)
  }

  function stopTimer() {
    if (timer) { clearInterval(timer); timer = null }
  }

  ctx.onCleanup(stopTimer)

  // ── Event wiring ──────────────────────────────────────────────────────────
  const applyPair = () => {
    const nb = baseIn.value.trim().toUpperCase()
    const nq = quoteIn.value.trim().toUpperCase()
    if (!nb || !nq) return
    base  = nb; quote = nq
    ctx.setState({ base, quote, paused, intervalS })
    ctx.emit('symbol', `${base}/${quote}`)
    fetchAll()
    startTimer()
  }

  goBtn.addEventListener('click', applyPair)
  ;[baseIn, quoteIn].forEach(el => {
    el.addEventListener('keydown', e => { if (e.key === 'Enter') applyPair() })
  })

  pauseBtn.addEventListener('click', () => {
    paused = !paused
    ctx.setState({ paused, base, quote, intervalS })
    setPauseBtnStyle()
    if (paused) { stopTimer(); countEl.textContent = '' }
    else { fetchAll(); startTimer() }
  })

  intSel.addEventListener('change', () => {
    intervalS = parseInt(intSel.value)
    ctx.setState({ intervalS, base, quote, paused })
    startTimer()
  })

  const offSymbol = ctx.on('symbol', s => {
    if (!s) return
    const parts = s.replace('/', '-').replace('_', '-').split('-')
    if (parts.length === 2 && parts[0] && parts[1]) {
      base = parts[0].toUpperCase(); quote = parts[1].toUpperCase()
      baseIn.value = base; quoteIn.value = quote
      fetchAll(); startTimer()
    }
  })
  ctx.onCleanup(offSymbol)

  ctx.onResume(() => { if (!paused) { fetchAll(); startTimer() } })

  // ── Loading state ─────────────────────────────────────────────────────────
  tbody.innerHTML = `<tr><td colspan="6" style="padding:24px;text-align:center;color:${isDark()?'#666':'#aaa'};">
    Fetching prices…
  </td></tr>`
  titleEl.textContent = `${base}/${quote} · Cross-Exchange Prices`

  // ── Initial fetch ─────────────────────────────────────────────────────────
  await fetchAll()
  startTimer()
}
