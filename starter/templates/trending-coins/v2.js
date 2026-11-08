// nexow:mobile-ready
// Trending Coins — the 15 most-searched coins on CoinGecko right now, each with its 7-day
// sparkline, price and 24h change; a diverging "pulse" of the whole list, hot sectors, a
// detail sheet with a scrubbable chart, and "spots": star a coin at today's price and see
// how it did after it trended.
// Data: CoinGecko public API (keyless) via ctx.data.http — /search/trending, then
// /coins/markets for sparklines and live prices (falls back to the trending payload).
// Storage: one ctx.store key per spot (`spot:<coinId>`); sort + rank snapshot in ctx.state.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'tc'
  root.innerHTML = ''

  // ── Formats ───────────────────────────────────────────────────────────────
  const LOC = 'en-US'
  const USD0 = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  const USD2 = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const USDS = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', maximumSignificantDigits: 4, minimumSignificantDigits: 2 })
  const USDC = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 })
  const PCT = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1, minimumFractionDigits: 1 })
  const PCT0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const TIME = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const DAYT = new Intl.DateTimeFormat(LOC, { weekday: 'short', hour: 'numeric' })
  const DATE = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const price = (v) => {
    if (!Number.isFinite(v)) return '—'
    if (v >= 1000) return USD0.format(v)
    if (v >= 1) return USD2.format(v)
    if (v <= 0) return USD2.format(0)
    // tiny prices: count the zeros as a subscript, the way crypto screens do ($0.0₅4541)
    if (v < 0.0001) {
      let z = Math.ceil(-Math.log10(v)) - 1 // zeros right after the decimal point
      let sig = Math.round(v * Math.pow(10, z + 4))
      if (sig >= 10000) { z--; sig = 1000 }
      if (z > 3 && z < 30) return '$0.0' + String(z).replace(/\d/g, (d) => '₀₁₂₃₄₅₆₇₈₉'[d]) + String(sig).replace(/0+$/, '')
    }
    // otherwise 4 significant digits, plain notation ($0.004123)
    const s = USDS.format(v)
    return s.includes('E') ? '$' + v.toPrecision(3) : s
  }
  const compact = (v) => (Number.isFinite(v) && v > 0 ? USDC.format(v) : '—')
  const pct = (v) => {
    if (!Number.isFinite(v)) return '—'
    const a = Math.abs(v)
    const s = a >= 100 ? PCT0.format(a) : PCT.format(a)
    return (v > 0 ? '+' : v < 0 ? '−' : '') + s + '%'
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const ago = (t) => {
    const s = Math.max(0, Math.round((Date.now() - t) / 1000))
    if (s < 45) return 'just now'
    const m = Math.round(s / 60)
    if (m < 60) return `${m} min ago`
    return 'at ' + TIME.format(t)
  }
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const num = (v) => { if (typeof v === 'number') return v; const n = Number(String(v ?? '').replace(/[^\d.eE-]/g, '')); return Number.isFinite(n) ? n : NaN }
  const sgn = (v) => (v > 0 ? 'up' : v < 0 ? 'dn' : 'fl')
  const svgI = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    flame: '<path d="M12 22c4 0 7-2.7 7-6.6 0-3.1-1.8-5.4-3.4-7.1-.4 1.7-1.3 3-2.6 3.6.3-3.4-1-6.6-4-8.9.2 3-1.3 5.1-2.8 7C5 11.6 5 13.4 5 15.4 5 19.3 8 22 12 22z"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    alert: '<path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/>'
  }

  // ── State ─────────────────────────────────────────────────────────────────
  const SORTS = [['trend', 'Trending'], ['gain', 'Gainers'], ['lose', 'Losers'], ['cap', 'Mkt cap']]
  let sort = SORTS.some((s) => s[0] === ctx.state?.sort) ? ctx.state.sort : 'trend'
  let coins = [] // trending coins, trend order
  let extra = new Map() // coin id -> market row for spotted coins outside the list
  let cats = []
  let prevRanks = Array.isArray(ctx.state?.prevRanks) ? ctx.state.prevRanks.slice(0, 30) : []
  let curRanks = Array.isArray(ctx.state?.ranks) ? ctx.state.ranks.slice(0, 30) : []
  let spots = new Map() // id -> { id, name, symbol, thumb, price, at }
  let storeOk = true
  let loadedAt = 0
  let marketsOk = true
  let phase = 'loading' // loading | ready | error
  let errMsg = ''
  let busy = false
  let alive = true
  let firstPaint = true
  let sheetId = null

  // ── Timers (stopped on pause) ─────────────────────────────────────────────
  const POLL_MS = 5 * 60 * 1000
  let pollT = 0, tickT = 0, toastT = 0
  function startTimers() {
    stopTimers()
    pollT = setInterval(() => { if (!ctx.paused && phase !== 'loading') load(false) }, POLL_MS)
    tickT = setInterval(() => { if (!ctx.paused) paintStamp() }, 30000)
  }
  function stopTimers() { clearInterval(pollT); clearInterval(tickT); pollT = tickT = 0 }

  // One rAF loop for number tweens only; idle when nothing moves, parked while paused.
  const tweens = new Map()
  let raf = 0
  function loop(now) {
    raf = 0
    if (ctx.paused) { flushTweens(); return }
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    if (tweens.size) raf = requestAnimationFrame(loop)
  }
  function tween(key, from, to, apply, dur = 800) {
    if (reduced || ctx.paused || !Number.isFinite(from) || from === to) { tweens.delete(key); apply(to); return }
    tweens.set(key, { from, to, apply, dur, start: 0 })
    if (!raf) raf = requestAnimationFrame(loop)
  }
  function flushTweens() { for (const t of tweens.values()) t.apply(t.to); tweens.clear(); if (raf) cancelAnimationFrame(raf); raf = 0 }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.tc{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.tc *{overflow-wrap:normal}
#root.tc svg{max-height:none!important;max-width:none!important}
#tc-app{--ember:#ff5a2c;--amber:#ffb020;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#tc-app.light{--page:color-mix(in srgb,var(--tbg) 92%,#ffe4d6);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(120,40,10,.06),0 10px 28px -12px rgba(120,40,10,.22);--soft:color-mix(in srgb,var(--tx) 5%,transparent);--emberTx:#e2400f;--sheet:var(--tbg)}
#tc-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 92%,#fff);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(255,255,255,.06);--emberTx:#ff7a4d;--sheet:color-mix(in srgb,var(--tbg) 88%,#fff)}
#tc-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#tc-app .up{color:var(--upc)} #tc-app .dn{color:var(--dnc)}
#tc-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s}
#tc-app button:active{transform:scale(.96)}
#root.tc #tc-app .ib{min-width:44px;min-height:44px;width:44px;height:44px;border-radius:14px;display:grid;place-items:center;font-size:15px;background:var(--soft)}
#tc-app .ib.spin svg{animation:tc-rot .8s linear infinite}
#tc-app .top{display:flex;align-items:center;gap:10px;padding:12px 16px 8px;flex:0 0 auto}
#tc-app .top .tt{flex:1;min-width:0}
#tc-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--emberTx);white-space:nowrap}
#tc-app .live{position:relative;width:7px;height:7px;border-radius:50%;background:var(--ember)}
#tc-app .live::after{content:"";position:absolute;inset:0;border-radius:50%;background:var(--ember);animation:tc-ping 2s ease-out infinite}
#tc-app.parked *,#tc-app.parked *::after{animation-play-state:paused!important}
#tc-app h1{margin:2px 0 0;font-size:26px;font-weight:800;letter-spacing:-.03em;line-height:1.1;white-space:nowrap}
#tc-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 16px max(24px,env(safe-area-inset-bottom))}
#tc-app .card{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);padding:14px;margin-bottom:14px}
/* hero (#1 trending) */
#root.tc #tc-app .hero{display:block;width:100%;text-align:left;min-height:0;position:relative;overflow:hidden;border-radius:26px;padding:16px 16px 0;margin-bottom:14px;color:#fff;
  background:radial-gradient(120% 90% at 100% 0%,#ffc14d 0%,transparent 55%),linear-gradient(150deg,#ff7a2f 0%,#ff4b2b 48%,#d81b60 100%);box-shadow:0 18px 40px -18px rgba(216,27,96,.55)}
#tc-app.dark .hero{background:radial-gradient(110% 80% at 100% 0%,rgba(255,176,32,.32) 0%,transparent 60%),linear-gradient(155deg,#3a160c 0%,#2a0d14 60%,#1a0a12 100%)!important;box-shadow:inset 0 0 0 1px rgba(255,120,70,.25)!important}
#tc-app .hero .crown{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;opacity:.92;white-space:nowrap}
#tc-app .hero .crown .rk{display:inline-grid;place-items:center;min-width:26px;height:22px;padding:0 7px;border-radius:999px;background:rgba(255,255,255,.22);letter-spacing:0}
#tc-app .hero .hd{display:flex;align-items:center;gap:12px;margin-top:12px}
#tc-app .hero .logo{width:48px;height:48px;flex:0 0 48px;border-radius:50%;background:rgba(255,255,255,.95);padding:3px;box-shadow:0 6px 16px -6px rgba(0,0,0,.4)}
#tc-app .hero .nm{flex:1;min-width:0}
#tc-app .hero .nm b{display:block;font-size:20px;font-weight:800;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tc-app .hero .nm span{display:block;font-size:13px;font-weight:600;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tc-app .hero .px{display:flex;align-items:baseline;gap:10px;margin-top:12px;white-space:nowrap}
#tc-app .hero .px b{font-size:34px;font-weight:800;letter-spacing:-.035em;line-height:1}
#tc-app .hero .chg{color:#fff;display:inline-flex;align-items:center;gap:3px;font-size:14px;font-weight:800;padding:4px 9px;border-radius:999px;background:rgba(255,255,255,.22)}
#tc-app.dark .hero .chg.up{color:#7cf0a8} #tc-app.dark .hero .chg.dn{color:#ff9a9a}
#root.tc #tc-app .hero .chart{max-width:none!important}
#tc-app .hero .chart{display:block;width:calc(100% + 32px);height:96px;margin:6px -16px 0}
#root.tc #tc-app .hero .chart svg{display:block;width:100%!important;height:96px!important}
/* pulse: one bar per coin, diverging around a mid line */
#tc-app .pulse .ph{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:10px}
#tc-app h2{margin:0;font-size:15px;font-weight:780;letter-spacing:-.01em;white-space:nowrap}
#tc-app .pulse .ph small{font-size:12.5px;font-weight:600;white-space:nowrap}
#tc-app .bars{position:relative;display:flex;align-items:stretch;gap:4px;height:92px}
#tc-app .bars::before{content:"";position:absolute;left:0;right:0;top:var(--mid,50%);height:1px;background:color-mix(in srgb,var(--tx) 14%,transparent)}
#root.tc #tc-app .bar{position:relative;flex:1 1 0;min-width:0;min-height:0;height:100%;border-radius:6px}
#tc-app .bar i{position:absolute;left:12%;right:12%;border-radius:4px;transition:height .7s cubic-bezier(.2,.8,.2,1)}
#tc-app .bar i.up{background:linear-gradient(to top,color-mix(in srgb,var(--upc) 55%,transparent),var(--upc))}
#tc-app .bar i.dn{background:linear-gradient(to bottom,color-mix(in srgb,var(--dnc) 55%,transparent),var(--dnc))}
#tc-app .bar.sel{background:var(--soft)}
#tc-app .nums{display:flex;gap:4px;margin-top:4px}
#tc-app .nums span{flex:1 1 0;min-width:0;text-align:center;font-size:9.5px;font-weight:800;color:color-mix(in srgb,var(--tx) 40%,transparent)}
#tc-app .nums span.hot{color:var(--emberTx)}
#tc-app .ratio{display:flex;height:6px;border-radius:6px;overflow:hidden;margin-top:12px;gap:2px}
#tc-app .ratio span{display:block;height:100%;border-radius:6px}
#tc-app .ratio .u{background:var(--upc)} #tc-app .ratio .d{background:var(--dnc)}
#tc-app .rlab{display:flex;justify-content:space-between;font-size:12px;font-weight:650;margin-top:6px}
/* sectors strip */
#tc-app .sech{display:flex;align-items:center;justify-content:space-between;margin:4px 2px 8px}
#root.tc #tc-app .strip{max-width:none!important}
#tc-app .strip{display:flex;gap:8px;overflow-x:auto;margin:0 -16px 16px;padding:2px 16px 4px;scrollbar-width:none;touch-action:pan-x pan-y}
#tc-app .strip::-webkit-scrollbar{display:none}
#tc-app .sec{flex:0 0 auto;display:flex;flex-direction:column;gap:2px;padding:10px 12px;border-radius:16px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);min-width:118px}
#tc-app .sec b{font-size:13.5px;font-weight:720;white-space:nowrap;max-width:160px;overflow:hidden;text-overflow:ellipsis}
#tc-app .sec span{font-size:12.5px;font-weight:700;white-space:nowrap}
#tc-app .sec small{font-size:11.5px;white-space:nowrap}
/* sort segment */
#tc-app .seg{display:flex;gap:4px;padding:4px;border-radius:16px;background:var(--soft);margin-bottom:10px}
#root.tc #tc-app .seg button{flex:1;min-height:36px;min-width:0;border-radius:12px;font-size:13.5px;font-weight:700;white-space:nowrap;color:color-mix(in srgb,var(--tx) 62%,transparent)}
#root.tc #tc-app .seg button.on{background:var(--card);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#tc-app.dark .seg button.on{background:color-mix(in srgb,var(--tbg) 80%,#fff)!important}
/* list */
#tc-app .list{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);padding:4px;margin-bottom:16px}
#tc-app .row{display:flex;align-items:center;gap:2px;padding:8px 2px 8px 6px;border-radius:18px;position:relative}
#tc-app .row + .row::before{content:"";position:absolute;top:0;left:54px;right:10px;height:1px;background:color-mix(in srgb,var(--tx) 7%,transparent)}
#root.tc #tc-app .row .open{flex:1;min-width:0;min-height:52px;display:flex;align-items:center;gap:9px;text-align:left;border-radius:14px}
#tc-app .row .open:active{transform:scale(.98)}
#tc-app .rk2{width:20px;flex:0 0 20px;text-align:center;font-size:13px;font-weight:800;color:color-mix(in srgb,var(--tx) 45%,transparent);position:relative}
#tc-app .rk2.hot{color:var(--emberTx)}
#tc-app .mv{position:absolute;left:50%;top:15px;transform:translateX(-50%);font-size:8.5px;font-weight:800;white-space:nowrap;letter-spacing:.02em}
#tc-app .mv.new{color:var(--emberTx)} #tc-app .mv.u{color:var(--upc)} #tc-app .mv.d{color:var(--dnc)}
#tc-app .lg{width:32px;height:32px;flex:0 0 32px;border-radius:50%;background:var(--soft);object-fit:cover}
#tc-app .lgph{display:grid;place-items:center;font-size:12px;font-weight:800;color:var(--emberTx)}
#tc-app .nmc{flex:1 1 auto;min-width:0}
#tc-app .nmc b{display:block;font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tc-app .nmc span{display:block;font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
#tc-app .sp{flex:0 0 50px;width:50px;height:26px}
#tc-app .sp svg,#tc-app .sp img{width:50px;height:26px;object-fit:contain;display:block}
#tc-app .pr{flex:0 0 auto;text-align:right;min-width:84px}
#tc-app .pr b{display:block;font-size:14.5px;font-weight:720;white-space:nowrap}
#tc-app .pill{display:inline-block;margin-top:3px;font-size:12px;font-weight:800;padding:2px 7px;border-radius:8px;white-space:nowrap}
#tc-app .pill.up{background:color-mix(in srgb,var(--upc) 15%,transparent)}
#tc-app .pill.dn{background:color-mix(in srgb,var(--dnc) 14%,transparent)}
#tc-app .pill.fl{background:var(--soft)}
#root.tc #tc-app .st{min-width:36px;min-height:44px;width:36px;display:grid;place-items:center;border-radius:12px;color:color-mix(in srgb,var(--tx) 30%,transparent)}
#tc-app .st.on{color:var(--amber)}
#tc-app .st.on svg{fill:var(--amber)}
#tc-app .st.pop svg{animation:tc-pop .45s cubic-bezier(.2,.9,.3,1.4)}
#tc-app .in{animation:tc-in .45s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0) * 32ms)}
/* spots */
#tc-app .spots .sh{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:6px}
#tc-app .spot{display:flex;align-items:center;gap:10px;padding:8px 0}
#tc-app .spot + .spot{border-top:1px solid color-mix(in srgb,var(--tx) 7%,transparent)}
#tc-app .spot .lg{width:30px;height:30px;flex-basis:30px}
#tc-app .spot .pl{font-size:15px;font-weight:800;white-space:nowrap}
#tc-app .spot .pl small{display:block;text-align:right;font-size:11.5px;font-weight:600}
#tc-app .tot{display:flex;align-items:center;gap:10px;padding:10px 12px;margin:2px 0 6px;border-radius:14px;background:var(--soft);font-size:13.5px;font-weight:650}
#tc-app .tot b{font-size:17px;font-weight:800;margin-left:auto}
#tc-app .empty{display:flex;flex-direction:column;align-items:center;text-align:center;padding:10px 6px 4px}
#tc-app .empty .em{width:44px;height:44px;border-radius:14px;display:grid;place-items:center;color:var(--amber);background:color-mix(in srgb,var(--amber) 15%,transparent);margin-bottom:8px}
#tc-app .empty p{margin:2px 0 12px;font-size:13.5px;line-height:1.4;max-width:290px}
#root.tc #tc-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;min-width:44px;padding:0 20px;border-radius:16px;font-size:15.5px;font-weight:750;white-space:nowrap}
#tc-app .btn.pri{color:#fff;background:linear-gradient(135deg,#ff7a2f,#ff4b2b 55%,#e0245e);box-shadow:0 10px 22px -10px rgba(255,75,43,.8)}
#tc-app .btn.sec{background:var(--soft)}
#tc-app .btn.w{width:100%}
#root.tc #tc-app .link{min-height:32px;min-width:0;font-size:13px;font-weight:700;color:var(--emberTx);white-space:nowrap}
#tc-app .foot{text-align:center;font-size:12px;line-height:1.5;padding:4px 0 8px}
#tc-app .note{display:flex;gap:8px;align-items:center;font-size:12.5px;font-weight:600;padding:9px 12px;border-radius:14px;margin-bottom:12px;background:color-mix(in srgb,var(--amber) 14%,transparent)}
/* skeleton & error */
#tc-app .sk{border-radius:22px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--tx) 10%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:tc-sh 1.3s linear infinite;margin-bottom:12px}
#tc-app .err{text-align:center;padding:48px 18px}
#tc-app .err .em{width:56px;height:56px;border-radius:18px;display:grid;place-items:center;margin:0 auto 12px;color:var(--emberTx);background:color-mix(in srgb,var(--ember) 13%,transparent)}
#tc-app .err h3{margin:0 0 6px;font-size:18px;font-weight:780}
#tc-app .err p{margin:0 0 18px;font-size:14px;line-height:1.45}
/* sheet */
#tc-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end;visibility:hidden}
#tc-app .layer.vis{visibility:visible}
#tc-app .scrim{position:absolute;inset:0;background:rgba(10,4,2,.42);opacity:0;transition:opacity .28s}
#root.tc #tc-app .sheet{max-width:none!important;max-height:92%!important}
#tc-app .sheet{position:relative;width:100%;display:flex;flex-direction:column;overflow:hidden;background:var(--sheet);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#tc-app .layer.open .scrim{opacity:1}
#tc-app .layer.open .sheet{transform:none}
#tc-app .sheet.drag{transition:none}
#tc-app .grab{display:flex;justify-content:center;padding:8px 0 4px;touch-action:none}
#tc-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#tc-app .shh{display:flex;align-items:center;gap:12px;padding:2px 10px 6px 18px;touch-action:none}
#tc-app .shh .lg{width:40px;height:40px;flex-basis:40px}
#tc-app .shh .nmc b{font-size:18px;font-weight:800}
#tc-app .shb{overflow:auto;overscroll-behavior:contain;padding:2px 18px 6px;min-height:0}
#tc-app .bigp{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
#tc-app .bigp b{font-size:34px;font-weight:800;letter-spacing:-.035em;white-space:nowrap}
#tc-app .bigp .when{font-size:13px;font-weight:600;white-space:nowrap}
#tc-app .dchart{position:relative;margin:8px -6px 4px;touch-action:none}
#tc-app .dchart svg{display:block;width:100%;height:170px}
#tc-app .tf{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:8px 0 12px}
#tc-app .tf div,#tc-app .kv div{background:var(--soft);border-radius:14px;padding:9px 11px}
#tc-app .tf small,#tc-app .kv small{display:block;font-size:11.5px;font-weight:650;margin-bottom:2px;white-space:nowrap}
#tc-app .tf b,#tc-app .kv b{font-size:15px;font-weight:780;white-space:nowrap}
#tc-app .kv{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px}
#tc-app .range{margin:2px 0 14px}
#tc-app .range .trk{position:relative;height:6px;border-radius:6px;background:linear-gradient(90deg,var(--dnc),var(--amber),var(--upc));opacity:.85;margin:8px 0 6px}
#tc-app .range .knob{position:absolute;top:50%;width:14px;height:14px;border-radius:50%;background:var(--sheet);border:3px solid var(--tx);transform:translate(-50%,-50%)}
#tc-app .range .ends{display:flex;justify-content:space-between;font-size:12px;font-weight:650}
#tc-app .spotbox{padding:12px;border-radius:16px;margin-bottom:10px;background:color-mix(in srgb,var(--amber) 13%,transparent);font-size:13.5px;font-weight:600;line-height:1.4}
#tc-app .spotbox b{font-weight:800}
/* toast */
#tc-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;min-height:50px;border-radius:16px;background:color-mix(in srgb,var(--tx) 92%,var(--tbg));color:var(--tbg);font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.25);transform:translateY(20px);opacity:0;transition:transform .28s cubic-bezier(.2,.9,.25,1),opacity .2s;pointer-events:none}
#tc-app .toast.show{transform:none;opacity:1;pointer-events:auto}
#tc-app .toast span{flex:1;min-width:0}
#root.tc #tc-app .toast button{min-height:38px;min-width:0;padding:0 14px;border-radius:12px;font-size:14px;font-weight:800;color:var(--amber);white-space:nowrap}
#tc-app.dark .toast button{color:#c2410c}
@keyframes tc-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes tc-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes tc-rot{to{transform:rotate(360deg)}}
@keyframes tc-pop{0%{transform:scale(.6) rotate(-20deg)}60%{transform:scale(1.3) rotate(8deg)}100%{transform:none}}
@keyframes tc-ping{0%{transform:scale(1);opacity:.55}80%,100%{transform:scale(3);opacity:0}}
@media (max-width:374px){#tc-app .sp{flex-basis:38px;width:38px}#tc-app .sp svg,#tc-app .sp img{width:38px}#tc-app .pr{min-width:70px}#root.tc #tc-app .row .open{gap:7px}#tc-app .rk2{width:18px;flex-basis:18px}#tc-app .row .lg{width:30px;height:30px;flex-basis:30px}#tc-app .nmc b{font-size:14.5px}#tc-app .pr b{font-size:14px}#root.tc #tc-app .st{width:32px;min-width:32px}#tc-app h1{font-size:24px}}
@media (prefers-reduced-motion:reduce){#tc-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'tc-app'
  root.append(style, app)

  function applyTheme() {
    const c = ctx.theme?.colors || {}
    const dark = !!ctx.theme?.dark
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
    app.style.setProperty('--upc', c.up || (dark ? '#22c55e' : '#16a34a'))
    app.style.setProperty('--dnc', c.down || (dark ? '#ef4444' : '#dc2626'))
  }
  applyTheme()

  // Skeleton BEFORE the first await
  app.innerHTML = `
    <div class="top"><div class="tt"><div class="eyebrow"><i class="live"></i>CoinGecko · searched now</div><h1>Trending Coins</h1></div>
      <button class="ib spin" aria-label="Loading" disabled>${svgI(I.refresh, 19)}</button></div>
    <div class="scroll" aria-busy="true">
      <div class="sk" style="height:236px;border-radius:26px"></div>
      <div class="sk" style="height:168px"></div>
      <div class="sk" style="height:46px;border-radius:16px"></div>
      ${Array.from({ length: 6 }, () => '<div class="sk" style="height:56px;border-radius:18px;margin-bottom:8px"></div>').join('')}
    </div>`

  // ── Data ──────────────────────────────────────────────────────────────────
  const API = 'https://api.coingecko.com/api/v3'
  function friendly(status) {
    if (status === 429) return 'CoinGecko is rate-limiting requests right now. Give it a minute and try again.'
    if (status >= 500) return `CoinGecko is having trouble (error ${status}). Try again shortly.`
    return `CoinGecko answered with an unexpected status (${status}).`
  }
  const downsample = (arr, n) => {
    if (!Array.isArray(arr)) return []
    const a = arr.filter((v) => Number.isFinite(v))
    if (a.length <= n) return a
    const out = []
    for (let i = 0; i < n; i++) out.push(a[Math.round((i * (a.length - 1)) / (n - 1))])
    return out
  }
  function fromTrending(entry, i) {
    const it = entry?.item
    if (!it || typeof it.id !== 'string') return null
    const d = it.data || {}
    const ch = d.price_change_percentage_24h || {}
    return {
      id: it.id, name: String(it.name || it.id), symbol: String(it.symbol || '').toUpperCase(), trend: i + 1,
      mcRank: Number.isFinite(it.market_cap_rank) ? it.market_cap_rank : null,
      thumb: it.large || it.small || it.thumb || '', sparkUrl: typeof d.sparkline === 'string' ? d.sparkline : '',
      price: num(d.price), ch24: num(ch.usd), ch1h: NaN, ch7d: NaN,
      mcap: num(d.market_cap), vol: num(d.total_volume), spark: [], hi: NaN, lo: NaN, ath: NaN, athCh: NaN, updated: 0
    }
  }
  function mergeMarket(c, m) {
    if (!m) return c
    const sp = m.sparkline_in_7d?.price
    return Object.assign(c, {
      price: Number.isFinite(m.current_price) ? m.current_price : c.price,
      ch24: Number.isFinite(m.price_change_percentage_24h_in_currency) ? m.price_change_percentage_24h_in_currency : (Number.isFinite(m.price_change_percentage_24h) ? m.price_change_percentage_24h : c.ch24),
      ch1h: num(m.price_change_percentage_1h_in_currency), ch7d: num(m.price_change_percentage_7d_in_currency),
      mcap: Number.isFinite(m.market_cap) && m.market_cap > 0 ? m.market_cap : c.mcap,
      vol: Number.isFinite(m.total_volume) ? m.total_volume : c.vol,
      mcRank: Number.isFinite(m.market_cap_rank) ? m.market_cap_rank : c.mcRank,
      spark: Array.isArray(sp) ? sp.filter((v) => Number.isFinite(v)) : c.spark,
      hi: num(m.high_24h), lo: num(m.low_24h), ath: num(m.ath), athCh: num(m.ath_change_percentage),
      thumb: c.thumb || m.image || '', updated: Date.parse(m.last_updated) || 0
    })
  }
  async function http(url, cacheSeconds) {
    const res = await ctx.data.http({ url, cacheSeconds })
    if (!res || typeof res.status !== 'number') throw new Error('No response from CoinGecko.')
    return res
  }

  async function load(manual) {
    if (busy || !alive) return
    busy = true
    paintBusy()
    try {
      const tr = await http(`${API}/search/trending`, manual ? 60 : 300)
      if (!alive) return
      if (tr.status < 200 || tr.status >= 300) throw new Error(friendly(tr.status))
      const body = tr.data && typeof tr.data === 'object' ? tr.data : null
      const list = (Array.isArray(body?.coins) ? body.coins : []).map(fromTrending).filter(Boolean)
      if (!list.length) throw new Error('CoinGecko returned an empty trending list.')
      cats = (Array.isArray(body.categories) ? body.categories : []).map((c) => ({
        name: String(c?.name || ''), ch: num(c?.data?.market_cap_change_percentage_24h?.usd), mcap: num(c?.data?.market_cap), n: num(c?.coins_count)
      })).filter((c) => c.name)

      // Live prices + 7d sparklines for trending coins AND spotted coins.
      const ids = [...new Set([...list.map((c) => c.id), ...spots.keys()])].slice(0, 60)
      const byId = new Map()
      try {
        const mk = await http(`${API}/coins/markets?vs_currency=usd&ids=${encodeURIComponent(ids.join(','))}&sparkline=true&price_change_percentage=1h,24h,7d&per_page=100`, manual ? 60 : 300)
        if (mk.status >= 200 && mk.status < 300 && Array.isArray(mk.data)) { for (const m of mk.data) if (m && m.id) byId.set(m.id, m); marketsOk = true } else marketsOk = false
      } catch { marketsOk = false }
      if (!alive) return
      for (const c of list) mergeMarket(c, byId.get(c.id))
      extra = new Map()
      for (const id of spots.keys()) if (!list.some((c) => c.id === id) && byId.has(id)) {
        const m = byId.get(id)
        extra.set(id, mergeMarket({ id, name: m.name, symbol: String(m.symbol || '').toUpperCase(), trend: null, thumb: m.image, price: NaN, ch24: NaN, spark: [] }, m))
      }

      // Rank snapshot: when the list changed since last time, the old one becomes the baseline.
      const ranks = list.map((c) => c.id)
      if (curRanks.length && curRanks.join() !== ranks.join()) prevRanks = curRanks
      curRanks = ranks
      ctx.setState({ ranks: curRanks, prevRanks })

      const old = new Map(coins.map((c) => [c.id, c.price]))
      coins = list
      loadedAt = Date.now()
      const wasError = phase !== 'ready'
      phase = 'ready'
      paint(wasError)
      if (!wasError) flashChanges(old)
      if (manual) toast(marketsOk ? 'Trending list refreshed' : 'Refreshed — sparklines unavailable right now')
    } catch (e) {
      if (!alive) return
      const msg = e?.message || 'Could not reach CoinGecko.'
      if (phase === 'ready') { toast(`Couldn't refresh · showing data from ${TIME.format(loadedAt)}`, 'Retry', () => load(true)) }
      else { phase = 'error'; errMsg = msg; paint(true) }
    } finally {
      busy = false
      paintBusy()
    }
  }

  async function loadSpots() {
    try {
      const rows = await ctx.store.list()
      spots = new Map()
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || typeof r.key !== 'string' || !r.key.startsWith('spot:')) continue
        const v = r.value
        if (!v || typeof v !== 'object' || !Number.isFinite(v.price) || v.price <= 0) continue
        const id = r.key.slice(5)
        spots.set(id, { id, name: String(v.name || id), symbol: String(v.symbol || ''), thumb: String(v.thumb || ''), price: v.price, at: Number(v.at) || Date.now(), trend: Number(v.trend) || null })
      }
      storeOk = true
    } catch { storeOk = false }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  const coinById = (id) => coins.find((c) => c.id === id) || extra.get(id) || ghost(id)
  // a spotted coin CoinGecko didn't price this time: still openable, so it can be removed
  function ghost(id) {
    const s = spots.get(id)
    return s ? { id, name: s.name, symbol: s.symbol, thumb: s.thumb, trend: null, mcRank: null, price: NaN, ch24: NaN, ch1h: NaN, ch7d: NaN, mcap: NaN, vol: NaN, spark: [], hi: NaN, lo: NaN, ath: NaN, athCh: NaN, updated: 0 } : null
  }
  const img = (url, cls, label) => url
    ? `<img class="${cls}" src="${esc(ctx.image(url))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fb="${esc((label || '?').slice(0, 2))}">`
    : `<span class="${cls} lgph">${esc((label || '?').slice(0, 2))}</span>`
  app.addEventListener('error', (e) => {
    const t = e.target
    if (t && t.tagName === 'IMG' && t.dataset.fb != null) {
      const s = document.createElement('span'); s.className = t.className + ' lgph'; s.textContent = t.dataset.fb; t.replaceWith(s)
    }
  }, true)

  function sparkSvg(arr, w, h, color, { fill = false, strokeW = 1.8, pad = 2, id = '' } = {}) {
    if (arr.length < 2) return ''
    let mn = Infinity, mx = -Infinity
    for (const v of arr) { if (v < mn) mn = v; if (v > mx) mx = v }
    const span = mx - mn || mx || 1
    const pts = arr.map((v, i) => [(i / (arr.length - 1)) * w, pad + (1 - (v - mn) / span) * (h - pad * 2)])
    const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('')
    const gid = 'g' + (id || Math.random().toString(36).slice(2, 8))
    const area = fill ? `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".38"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><path d="${d}L${w} ${h}L0 ${h}Z" fill="url(#${gid})"/>` : ''
    return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="none" aria-hidden="true">${area}<path d="${d}" fill="none" stroke="${color}" stroke-width="${strokeW}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`
  }
  const rowSpark = (c) => {
    const pts = downsample(c.spark, 42)
    if (pts.length > 1) {
      const up = pts[pts.length - 1] >= pts[0]
      return sparkSvg(pts, 64, 28, up ? 'var(--upc)' : 'var(--dnc)', { id: 'r' + c.trend })
    }
    return c.sparkUrl ? `<img src="${esc(ctx.image(c.sparkUrl))}" alt="" loading="lazy">` : ''
  }
  function moveBadge(c) {
    if (!prevRanks.length || !c.trend) return ''
    const was = prevRanks.indexOf(c.id)
    if (was < 0) return '<span class="mv new">NEW</span>'
    const d = was + 1 - c.trend
    if (d > 0) return `<span class="mv u">▲${d}</span>`
    if (d < 0) return `<span class="mv d">▼${-d}</span>`
    return ''
  }
  function sorted() {
    const a = coins.slice()
    const n = (v, d) => (Number.isFinite(v) ? v : d)
    if (sort === 'gain') a.sort((x, y) => n(y.ch24, -1e9) - n(x.ch24, -1e9))
    else if (sort === 'lose') a.sort((x, y) => n(x.ch24, 1e9) - n(y.ch24, 1e9))
    else if (sort === 'cap') a.sort((x, y) => n(y.mcap, -1) - n(x.mcap, -1))
    return a
  }

  // ── Paint ─────────────────────────────────────────────────────────────────
  let scrollEl = null
  function paint(stagger) {
    flushTweens()
    if (phase === 'error') {
      app.innerHTML = `${topHtml()}<div class="scroll"><div class="err" role="alert"><div class="em">${svgI(I.alert, 26)}</div>
        <h3>Trending list unavailable</h3><p class="mut">${esc(errMsg)}</p>
        <button class="btn pri" data-act="retry">Retry</button></div></div>${layerHtml()}<div class="toast" role="status"><span></span></div>`
      scrollEl = app.querySelector('.scroll')
      return
    }
    const keep = scrollEl ? scrollEl.scrollTop : 0
    const ups = coins.filter((c) => c.ch24 > 0).length
    const downs = coins.filter((c) => c.ch24 < 0).length
    ctx.glance?.set({ template: 'list', title: 'Trending on CoinGecko', accent: 'orange', staleAfter: 6 * 3600, items: [...coins].sort((a, b) => (a.trend ?? 99) - (b.trend ?? 99)).slice(0, 5).map((c) => ({ label: `${c.symbol} · ${c.name}`, value: Number.isFinite(c.ch24) ? pct(c.ch24) : undefined, state: c.ch24 > 0 ? 'good' : c.ch24 < 0 ? 'bad' : 'neutral' })) }).catch(() => {})
    app.innerHTML = `${topHtml()}
      <div class="scroll">
        ${!marketsOk ? `<div class="note">${svgI(I.alert, 16)}<span>Live sparklines are unavailable right now — showing CoinGecko's trending snapshot.</span></div>` : ''}
        ${heroHtml(coins[0])}
        ${pulseHtml(ups, downs)}
        ${cats.length ? `<div class="sech"><h2>Hot sectors</h2><span class="mut" style="font-size:12.5px;font-weight:600">24h market cap</span></div>
          <div class="strip">${cats.map((c) => `<div class="sec"><b>${esc(c.name)}</b><span class="${sgn(c.ch)}">${pct(c.ch)}</span><small class="mut">${compact(c.mcap)}${Number.isFinite(c.n) ? ` · ${c.n} coins` : ''}</small></div>`).join('')}</div>` : ''}
        <div class="seg" role="tablist">${SORTS.map(([k, l]) => `<button role="tab" aria-selected="${k === sort}" class="${k === sort ? 'on' : ''}" data-sort="${k}">${l}</button>`).join('')}</div>
        <div class="list">${listHtml(stagger)}</div>
        ${spotsHtml()}
        <div class="foot mut">Ranked by CoinGecko search activity over the last 24 hours.<br>Prices in USD · data: CoinGecko · <span data-stamp>updated ${ago(loadedAt)}</span></div>
      </div>${layerHtml()}<div class="toast" role="status"><span></span></div>`
    scrollEl = app.querySelector('.scroll')
    scrollEl.scrollTop = keep
    // tween hero change % and pulse bars
    const hc = app.querySelector('[data-hchg]')
    const h0 = coins[0]
    if (hc && h0 && Number.isFinite(h0.ch24) && (stagger || firstPaint)) tween('hero', 0, h0.ch24, (v) => { hc.textContent = (v >= 0 ? '▲ ' : '▼ ') + pct(v).replace(/^[+−]/, '') })
    if (firstPaint || stagger) {
      const bars = [...app.querySelectorAll('.bar i')]
      if (!reduced && !ctx.paused && bars.length) {
        bars.forEach((b) => { b.dataset.h = b.style.height; b.style.height = '0%' })
        void bars[0].offsetHeight // commit the 0% frame so the transition runs
        bars.forEach((b) => { b.style.height = b.dataset.h })
      }
    }
    firstPaint = false
    if (sheetId) {
      const layer = app.querySelector('.layer')
      layer.classList.add('vis', 'open'); layer.setAttribute('aria-hidden', 'false')
      renderSheet(sheetId, true)
    }
  }
  function topHtml() {
    return `<div class="top"><div class="tt"><div class="eyebrow"><i class="live"></i>CoinGecko · searched now</div><h1>Trending Coins</h1></div>
      <button class="ib${busy ? ' spin' : ''}" data-act="refresh" aria-label="Refresh">${svgI(I.refresh, 19)}</button></div>`
  }
  function heroHtml(c) {
    if (!c) return ''
    const pts = downsample(c.spark, 80)
    const chartSvg = pts.length > 1 ? sparkSvg(pts, 360, 96, '#ffffff', { fill: true, strokeW: 2.4, pad: 10, id: 'hero' }) : ''
    const dir = sgn(c.ch24)
    return `<button class="hero in" data-open="${esc(c.id)}" aria-label="Open ${esc(c.name)}">
      <div class="crown"><span class="rk">#1</span>${svgI(I.flame, 14, 2.2)}Most searched right now</div>
      <div class="hd">${img(c.thumb, 'logo', c.symbol)}<div class="nm"><b>${esc(c.name)}</b><span>${esc(c.symbol)}${c.mcRank ? ` · mkt cap #${c.mcRank}` : ''} · vol ${compact(c.vol)}</span></div></div>
      <div class="px"><b>${price(c.price)}</b><span class="chg ${dir}" data-hchg>${Number.isFinite(c.ch24) ? (c.ch24 >= 0 ? '▲ ' : '▼ ') + pct(c.ch24).replace(/^[+−]/, '') : '—'}</span><span style="font-size:12.5px;font-weight:650;opacity:.75">24h</span></div>
      ${chartSvg ? `<div class="chart">${chartSvg}</div>` : '<div style="height:16px"></div>'}
    </button>`
  }
  function pulseHtml(ups, downs) {
    const vals = coins.map((c) => (Number.isFinite(c.ch24) ? c.ch24 : 0))
    // sqrt scale so one +270% outlier doesn't flatten everything else
    const upM0 = Math.max(0, ...vals.map((v) => (v > 0 ? Math.sqrt(v) : 0)))
    const dnM0 = Math.max(0, ...vals.map((v) => (v < 0 ? Math.sqrt(-v) : 0)))
    const tot0 = Math.max(1, upM0 + dnM0)
    // each side keeps at least 22% of the height; the mid line sits where the data needs it
    const upM = Math.max(upM0, tot0 * 0.22), dnM = Math.max(dnM0, tot0 * 0.22)
    const unit = 96 / (upM + dnM)
    const mid = (upM * unit + 2).toFixed(1)
    const best = coins.reduce((b, c) => (Number.isFinite(c.ch24) && (!b || c.ch24 > b.ch24) ? c : b), null)
    const total = Math.max(1, ups + downs)
    const mood = ups > downs * 1.5 ? 'Mostly green' : downs > ups * 1.5 ? 'Mostly red' : 'Mixed'
    return `<div class="card pulse in" style="--i:1">
      <div class="ph"><h2>Today's pulse</h2><small class="mut">${mood}${best && best.ch24 > 0 ? ` · top ${esc(best.symbol)} <span class="up">${pct(best.ch24)}</span>` : ''}</small></div>
      <div class="bars" style="--mid:${mid}%">${coins.map((c, i) => {
        const v = vals[i]
        const h = Math.max(3, Math.sqrt(Math.abs(v)) * unit)
        return `<button class="bar" data-open="${esc(c.id)}" aria-label="${esc(c.name)} ${pct(c.ch24)}"><i class="${v >= 0 ? 'up' : 'dn'}" style="height:${h.toFixed(1)}%;${v >= 0 ? `bottom:${(100 - mid).toFixed(1)}%` : `top:${mid}%`}"></i></button>`
      }).join('')}</div>
      <div class="nums">${coins.map((c, i) => `<span${i === 0 ? ' class="hot"' : ''}>${i + 1}</span>`).join('')}</div>
      <div class="ratio"><span class="u" style="flex:${ups}"></span><span class="d" style="flex:${downs}"></span>${ups + downs === 0 ? '<span style="flex:1;background:var(--soft)"></span>' : ''}</div>
      <div class="rlab"><span class="up">${ups} up</span><span class="mut">${Math.round((ups / total) * 100)}% of the list is green</span><span class="dn">${downs} down</span></div>
    </div>`
  }
  function listHtml(stagger) {
    return sorted().map((c, i) => {
      const dir = sgn(c.ch24)
      const on = spots.has(c.id)
      return `<div class="row${stagger ? ' in' : ''}" style="--i:${Math.min(i, 12)}">
        <button class="open" data-open="${esc(c.id)}">
          <span class="rk2${c.trend <= 3 ? ' hot' : ''}">${c.trend}${moveBadge(c)}</span>
          ${img(c.thumb, 'lg', c.symbol)}
          <span class="nmc"><b>${esc(c.name)}</b><span class="mut">${esc(c.symbol)}${sort === 'cap' ? ` · ${compact(c.mcap)}` : ''}</span></span>
          <span class="sp">${rowSpark(c)}</span>
          <span class="pr"><b data-px="${esc(c.id)}">${price(c.price)}</b><span class="pill ${dir}">${pct(c.ch24)}</span></span>
        </button>
        <button class="st${on ? ' on' : ''}" data-star="${esc(c.id)}" aria-pressed="${on}" aria-label="${on ? 'Remove spot' : 'Spot'} ${esc(c.name)}">${svgI(I.star, 20, 1.8)}</button>
      </div>`
    }).join('')
  }
  function spotPerf(s) {
    const c = coinById(s.id)
    const now = c && Number.isFinite(c.price) ? c.price : NaN
    return { c, now, ch: Number.isFinite(now) ? (now / s.price - 1) * 100 : NaN }
  }
  function spotsHtml() {
    const list = [...spots.values()].sort((a, b) => b.at - a.at)
    const head = `<div class="sh"><h2>Your spots</h2>${list.length ? `<span class="mut" style="font-size:12.5px;font-weight:600">since you starred</span>` : ''}</div>`
    if (!storeOk) {
      return `<div class="card spots">${head}<div class="empty"><p class="mut">Your spots couldn't be loaded. The trending list still works.</p><button class="btn sec" data-act="reloadspots">Retry</button></div></div>`
    }
    if (!list.length) {
      return `<div class="card spots in" style="--i:3">${head}<div class="empty"><div class="em">${svgI(I.star, 22, 2)}</div>
        <p class="mut">Star a coin to lock in today's price, then come back to see if catching the trend paid off.</p>
        <button class="btn pri" data-act="spot3">${svgI(I.flame, 18, 2.2)}Spot today's top 3</button></div></div>`
    }
    const perfs = list.map((s) => ({ s, ...spotPerf(s) }))
    const valid = perfs.filter((p) => Number.isFinite(p.ch))
    const avg = valid.length ? valid.reduce((a, p) => a + p.ch, 0) / valid.length : NaN
    return `<div class="card spots in" style="--i:3">${head}
      ${valid.length > 1 ? `<div class="tot"><span class="mut">Average across spots</span><b class="${sgn(avg)}">${pct(avg)}</b></div>` : ''}
      ${perfs.map(({ s, c, now, ch }) => `<div class="spot">
        <button class="open" data-open="${esc(s.id)}" style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;text-align:left;min-height:44px">
          ${img((c && c.thumb) || s.thumb, 'lg', s.symbol)}
          <span class="nmc"><b>${esc(s.name)}</b><span class="mut">${esc(DATE.format(s.at))} at ${price(s.price)}${c && c.trend ? ` · now #${c.trend}` : ' · off the list'}</span></span>
          <span class="pl ${sgn(ch)}">${Number.isFinite(ch) ? pct(ch) : '—'}<small class="mut">${price(now)}</small></span>
        </button></div>`).join('')}
    </div>`
  }
  function layerHtml() {
    return `<div class="layer" aria-hidden="true"><div class="scrim" data-act="close"></div><div class="sheet" role="dialog" aria-modal="true" aria-label="Coin details"></div></div>`
  }
  function paintBusy() {
    const b = app.querySelector('[data-act=refresh]')
    if (b) { b.classList.toggle('spin', busy); b.disabled = busy }
  }
  function paintStamp() {
    const s = app.querySelector('[data-stamp]')
    if (s && loadedAt) s.textContent = 'updated ' + ago(loadedAt)
  }
  function flashChanges(old) {
    for (const el of app.querySelectorAll('[data-px]')) {
      const c = coinById(el.dataset.px)
      const was = old.get(el.dataset.px)
      if (!c || !Number.isFinite(was) || was === c.price || reduced) continue
      el.animate?.([{ color: c.price > was ? 'var(--upc)' : 'var(--dnc)' }, { color: 'inherit' }], { duration: 1200, easing: 'ease-out' })
    }
  }

  // ── Detail sheet ──────────────────────────────────────────────────────────
  function renderSheet(id, refreshOnly) {
    const c = coinById(id)
    const sheet = app.querySelector('.sheet')
    if (!c || !sheet) return
    const s = spots.get(id)
    const pts = c.spark.length > 1 ? c.spark : []
    const dir7 = pts.length > 1 ? (pts[pts.length - 1] >= pts[0] ? 'up' : 'dn') : sgn(c.ch24)
    const rangeP = Number.isFinite(c.hi) && Number.isFinite(c.lo) && c.hi > c.lo ? Math.min(100, Math.max(0, ((c.price - c.lo) / (c.hi - c.lo)) * 100)) : null
    const perf = s ? spotPerf(s) : null
    sheet.innerHTML = `<div class="grab"><span></span></div>
      <div class="shh">${img(c.thumb, 'lg', c.symbol)}<div class="nmc"><b>${esc(c.name)}</b><span class="mut">${esc(c.symbol)}${c.trend ? ` · #${c.trend} trending` : ''}${c.mcRank ? ` · mkt cap #${c.mcRank}` : ''}</span></div>
        <button class="ib" data-act="close" aria-label="Close">${svgI(I.x, 18)}</button></div>
      <div class="shb">
        <div class="bigp"><b data-sp>${price(c.price)}</b><span class="pill ${sgn(c.ch24)}" data-sc>${pct(c.ch24)} 24h</span><span class="when mut" data-sw>${pts.length ? 'Drag the chart to scrub 7 days' : ''}</span></div>
        ${pts.length ? `<div class="dchart" data-chart></div>` : `<p class="mut" style="font-size:13.5px">The 7-day chart is unavailable right now.</p>`}
        <div class="tf"><div><small class="mut">1 hour</small><b class="${sgn(c.ch1h)}">${pct(c.ch1h)}</b></div><div><small class="mut">24 hours</small><b class="${sgn(c.ch24)}">${pct(c.ch24)}</b></div><div><small class="mut">7 days</small><b class="${sgn(c.ch7d)}">${pct(c.ch7d)}</b></div></div>
        ${rangeP != null ? `<div class="range"><small class="mut" style="font-size:12px;font-weight:650">24h range</small><div class="trk"><span class="knob" style="left:${rangeP.toFixed(1)}%"></span></div><div class="ends"><span>${price(c.lo)}</span><span>${price(c.hi)}</span></div></div>` : ''}
        <div class="kv"><div><small class="mut">Market cap</small><b>${compact(c.mcap)}</b></div><div><small class="mut">24h volume</small><b>${compact(c.vol)}</b></div>
          ${Number.isFinite(c.ath) ? `<div><small class="mut">All-time high</small><b>${price(c.ath)}</b></div><div><small class="mut">From ATH</small><b class="${sgn(c.athCh)}">${pct(c.athCh)}</b></div>` : ''}</div>
        ${s ? `<div class="spotbox">You spotted <b>${esc(c.symbol)}</b> on ${esc(DATE.format(s.at))} at <b>${price(s.price)}</b>${perf && Number.isFinite(perf.ch) ? ` — <b class="${sgn(perf.ch)}">${pct(perf.ch)}</b> since.` : '.'}</div>
          <button class="btn sec w" data-star="${esc(c.id)}">Remove spot</button>`
        : `<button class="btn pri w" data-star="${esc(c.id)}" ${Number.isFinite(c.price) ? '' : 'disabled'}>${svgI(I.star, 18, 2)}Spot at ${price(c.price)}</button>`}
        <p class="mut" style="font-size:12px;text-align:center;margin:12px 0 4px">Trending reflects search interest, not a recommendation.</p>
      </div>`
    const host = sheet.querySelector('[data-chart]')
    if (host) drawDetail(host, c, pts, dir7)
    if (!refreshOnly) sheet.querySelector('.shb').scrollTop = 0
  }
  function drawDetail(host, c, pts, dir) {
    const w = Math.max(240, Math.round(host.clientWidth || 340)), h = 170, padT = 14, padB = 22
    let mn = Infinity, mx = -Infinity, iMn = 0, iMx = 0
    pts.forEach((v, i) => { if (v < mn) { mn = v; iMn = i } if (v > mx) { mx = v; iMx = i } })
    const span = mx - mn || mx || 1
    const X = (i) => (i / (pts.length - 1)) * w
    const Y = (v) => padT + (1 - (v - mn) / span) * (h - padT - padB)
    const d = pts.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join('')
    const col = dir === 'up' ? 'var(--upc)' : 'var(--dnc)'
    const end = c.updated || loadedAt || Date.now()
    const step = (7 * 24 * 3600 * 1000) / (pts.length - 1)
    const tAt = (i) => end - (pts.length - 1 - i) * step
    const lab = (i, v, anchor) => `<text x="${Math.min(w - 4, Math.max(4, X(i))).toFixed(1)}" y="${anchor === 'top' ? (Y(v) - 5).toFixed(1) : (Y(v) + 14).toFixed(1)}" text-anchor="${X(i) < 50 ? 'start' : X(i) > w - 50 ? 'end' : 'middle'}" font-size="10.5" font-weight="700" fill="currentColor" opacity=".55">${esc(price(v))}</text>`
    host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="color:var(--tx)">
      <defs><linearGradient id="tcdg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".3"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
      <path d="${d}L${w} ${h - padB}L0 ${h - padB}Z" fill="url(#tcdg)"/>
      <path d="${d}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
      ${lab(iMx, mx, 'top')}${lab(iMn, mn, 'bottom')}
      ${[0, 0.5, 1].map((f) => `<text x="${(f * w).toFixed(1)}" y="${h - 4}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}" font-size="10.5" font-weight="650" fill="currentColor" opacity=".45">${f === 1 ? 'Now' : esc(DATE.format(tAt(Math.round(f * (pts.length - 1)))))}</text>`).join('')}
      <g data-x style="display:none"><line y1="${padT - 6}" y2="${h - padB}" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="3 3"/><circle r="5.5" fill="${col}" stroke="var(--sheet)" stroke-width="2.5"/></g>
    </svg>`
    const g = host.querySelector('[data-x]'), line = g.querySelector('line'), dot = g.querySelector('circle')
    const bp = app.querySelector('[data-sp]'), bc = app.querySelector('[data-sc]'), bw = app.querySelector('[data-sw]')
    const base = { p: bp.textContent, c: bc.textContent, cls: bc.className, w: bw.textContent }
    const at = (clientX) => {
      const r = host.getBoundingClientRect()
      const i = Math.round(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * (pts.length - 1))
      const x = X(i), y = Y(pts[i])
      g.style.display = ''
      line.setAttribute('x1', x); line.setAttribute('x2', x); dot.setAttribute('cx', x); dot.setAttribute('cy', y)
      const ch = (c.price / pts[i] - 1) * 100
      bp.textContent = price(pts[i])
      bc.textContent = `${pct(ch)} since`
      bc.className = 'pill ' + sgn(ch)
      bw.textContent = DAYT.format(tAt(i))
    }
    const reset = () => { g.style.display = 'none'; bp.textContent = base.p; bc.textContent = base.c; bc.className = base.cls; bw.textContent = base.w }
    let pid = null
    host.onpointerdown = (e) => { pid = e.pointerId; try { host.setPointerCapture?.(e.pointerId) } catch {} at(e.clientX) }
    host.onpointermove = (e) => { if (pid === e.pointerId) at(e.clientX) }
    host.onpointerup = host.onpointercancel = (e) => { if (pid === e.pointerId) { pid = null; reset() } }
  }
  function openSheet(id) {
    if (!coinById(id)) return
    sheetId = id
    renderSheet(id)
    const layer = app.querySelector('.layer')
    layer.classList.add('vis'); layer.setAttribute('aria-hidden', 'false')
    void layer.offsetHeight // commit the closed position so the sheet slides in
    layer.classList.add('open')
  }
  let closeT = 0
  function closeSheet() {
    const layer = app.querySelector('.layer')
    if (!layer || !sheetId) return
    sheetId = null
    layer.classList.remove('open'); layer.setAttribute('aria-hidden', 'true')
    const sh = layer.querySelector('.sheet'); sh.style.transform = ''
    clearTimeout(closeT)
    closeT = setTimeout(() => { if (!sheetId) layer.classList.remove('vis') }, ctx.paused || reduced ? 0 : 340)
  }
  // swipe down to dismiss (grab bar + header)
  let drag = null
  app.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.grab, .shh')
    if (!h || e.target.closest('button')) return
    const sh = app.querySelector('.sheet')
    drag = { y: e.clientY, dy: 0, sh, id: e.pointerId, t: performance.now() }
    sh.classList.add('drag')
  })
  app.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return
    drag.dy = Math.max(0, e.clientY - drag.y)
    drag.sh.style.transform = `translateY(${drag.dy}px)`
  })
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return
    const { dy, sh, t } = drag
    drag = null
    sh.classList.remove('drag')
    const v = dy / Math.max(1, performance.now() - t)
    if (dy > 110 || (dy > 40 && v > 0.6)) closeSheet()
    else sh.style.transform = ''
  }
  app.addEventListener('pointerup', endDrag)
  app.addEventListener('pointercancel', endDrag)
  const onKey = (e) => { if (e.key === 'Escape' && sheetId) closeSheet() }
  document.addEventListener('keydown', onKey)

  // ── Spots ─────────────────────────────────────────────────────────────────
  async function toggleSpot(id, silent) {
    const c = coinById(id)
    if (spots.has(id)) {
      const prev = spots.get(id)
      spots.delete(id)
      refreshAfterSpot(id, false)
      try { await ctx.store.delete('spot:' + id) } catch { spots.set(id, prev); refreshAfterSpot(id, true); toast('Could not remove the spot. Try again.'); return }
      if (!silent) toast(`${prev.symbol || prev.name} unspotted`, 'Undo', () => { if (!spots.has(id)) saveSpot(prev) })
      return
    }
    if (!c || !Number.isFinite(c.price) || c.price <= 0) { toast('No live price for this coin yet.'); return }
    const s = { id, name: c.name, symbol: c.symbol, thumb: c.thumb, price: c.price, at: Date.now(), trend: c.trend }
    await saveSpot(s, silent)
  }
  async function saveSpot(s, silent) {
    spots.set(s.id, s)
    refreshAfterSpot(s.id, true)
    try {
      await ctx.store.put('spot:' + s.id, { name: s.name, symbol: s.symbol, thumb: s.thumb, price: s.price, at: s.at, trend: s.trend })
      if (!silent) toast(`Spotted ${s.symbol} at ${price(s.price)}`)
    } catch {
      spots.delete(s.id); refreshAfterSpot(s.id, false); toast("Couldn't save the spot. Try again.")
    }
  }
  function refreshAfterSpot(id, on) {
    if (phase !== 'ready') return
    const btn = app.querySelector(`.list [data-star="${CSS.escape(id)}"]`)
    if (btn) {
      btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', String(on))
      btn.classList.remove('pop'); void btn.offsetWidth; if (on) btn.classList.add('pop')
    }
    const sp = app.querySelector('.spots')
    if (sp) { const t = document.createElement('div'); t.innerHTML = spotsHtml(); const n = t.firstElementChild; n.classList.remove('in'); sp.replaceWith(n) }
    if (sheetId) { if (coinById(sheetId)) renderSheet(sheetId, true); else closeSheet() }
  }

  // ── Toast ─────────────────────────────────────────────────────────────────
  let toastAct = null
  function toast(msg, act, fn) {
    const t = app.querySelector('.toast')
    if (!t) return
    toastAct = fn || null
    t.innerHTML = `<span>${esc(msg)}</span>${act ? `<button data-act="toast">${esc(act)}</button>` : ''}`
    t.classList.add('show')
    clearTimeout(toastT)
    toastT = setTimeout(hideToast, act ? 4500 : 2400)
  }
  function hideToast() { clearTimeout(toastT); toastT = 0; app.querySelector('.toast')?.classList.remove('show') }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', async (e) => {
    const t = e.target.closest('button, [data-act]')
    if (!t || t.disabled) return
    const act = t.dataset.act
    if (t.dataset.star) { e.stopPropagation(); toggleSpot(t.dataset.star); return }
    if (t.dataset.open) { openSheet(t.dataset.open); return }
    if (t.dataset.sort) {
      if (t.dataset.sort === sort) return
      sort = t.dataset.sort
      ctx.setState({ sort })
      app.querySelectorAll('.seg button').forEach((b) => { const on = b.dataset.sort === sort; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)) })
      app.querySelector('.list').innerHTML = listHtml(true)
      return
    }
    if (act === 'refresh') load(true)
    else if (act === 'retry') { phase = 'loading'; firstPaint = true; t.disabled = true; t.textContent = 'Retrying…'; load(true) }
    else if (act === 'close') closeSheet()
    else if (act === 'toast') { const f = toastAct; hideToast(); f?.() }
    else if (act === 'reloadspots') { await loadSpots(); if (alive) { paint(false); if (storeOk) load(false) } }
    else if (act === 'spot3') {
      const top = coins.filter((c) => Number.isFinite(c.price) && c.price > 0).slice(0, 3)
      for (const c of top.slice().reverse()) if (!spots.has(c.id)) await toggleSpot(c.id, true)
      if (alive) toast(`Spotted ${top.map((c) => c.symbol).join(', ')} — check back tomorrow`)
    }
  })

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange?.(() => { applyTheme(); if (phase === 'ready' && sheetId) renderSheet(sheetId, true) })
  const offPause = ctx.onPause?.(() => { stopTimers(); flushTweens(); hideToast(); app.classList.add('parked') })
  const offResume = ctx.onResume?.(() => {
    app.classList.remove('parked')
    startTimers()
    if (phase === 'ready' && Date.now() - loadedAt > 3 * 60 * 1000) load(false)
    else paintStamp()
  })
  ctx.onCleanup?.(() => {
    alive = false
    stopTimers(); flushTweens(); clearTimeout(toastT); clearTimeout(closeT)
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  await loadSpots()
  if (!alive) return
  await load(false)
  if (alive && !ctx.paused) startTimers()
}
