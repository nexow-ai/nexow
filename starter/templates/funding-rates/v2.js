// nexow:mobile-ready
// Funding Rates — perpetual-futures funding for the major coins, annualised.
// A "tilt" hero shows who is paying across your board (longs or shorts) with a live
// countdown to the next settlement; every coin row carries a funding tape of its recent
// settlements; a detail sheet has a scrubbable 30-day history, averages and a carry
// calculator (what a long or short of $X pays or earns); the board edges list the most
// extreme liquid perps on the exchange.
// Data: Binance USDⓈ-M public futures API (keyless) via ctx.data.http —
//   /fapi/v1/premiumIndex (live rate + next settlement), /fapi/v1/ticker/24hr (price,
//   volume), /fapi/v1/fundingInfo (non-8h intervals), /fapi/v1/fundingRate (history).
// If Binance refuses the request from the host's region (HTTP 451/403), the widget falls
// back to Hyperliquid's public info API and says so in the UI — real data either way.
// Storage: one ctx.store key per coin on the board (`coin:<BASE>` -> { at }); until the
// user edits the board it shows a default set of majors. UI prefs in ctx.state.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'fr'
  root.innerHTML = ''

  // ── Formats ───────────────────────────────────────────────────────────────
  const LOC = 'en-US'
  const USD0 = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  const USD2 = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const USDS = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', maximumSignificantDigits: 4 })
  const USDC = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 })
  const N1 = new Intl.NumberFormat(LOC, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const N0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const N4 = new Intl.NumberFormat(LOC, { minimumFractionDigits: 4, maximumFractionDigits: 4 })
  const TIME = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const DT = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const DATE = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const num = (v) => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : NaN }
  const sign = (v) => (v > 0 ? '+' : v < 0 ? '−' : '')
  const price = (v) => {
    if (!Number.isFinite(v) || v <= 0) return '—'
    if (v >= 1000) return USD0.format(v)
    if (v >= 1) return USD2.format(v)
    return USDS.format(v)
  }
  const usd = (v) => (Math.abs(v) >= 1000 ? USD0.format(Math.abs(v)) : USD2.format(Math.abs(v)))
  const apr = (v) => { if (!Number.isFinite(v)) return '—'; const a = Math.abs(v); return sign(Math.round(a * 10) / 10 ? v : 0) + (a >= 100 ? N0.format(a) : N1.format(a)) + '%' }
  const rpct = (v) => (Number.isFinite(v) ? sign(Math.abs(v) < 5e-5 ? 0 : v) + N4.format(Math.abs(v)) + '%' : '—')
  const dir = (v) => (v > 0.0005 ? 'hot' : v < -0.0005 ? 'cool' : 'flat')
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); if (s < 45) return 'just now'; const m = Math.round(s / 60); return m < 60 ? `${m} min ago` : 'at ' + TIME.format(t) }
  const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ':' : '') + String(m).padStart(h ? 2 : 1, '0') + ':' + String(x).padStart(2, '0') }
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const svgI = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    edit: '<path d="M4 7h10M4 12h7M4 17h9"/><path d="M18 9v8M14 13h8"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    alert: '<path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/>',
    bolt: '<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>'
  }

  // ── Constants & state ─────────────────────────────────────────────────────
  const BN = 'https://fapi.binance.com'
  const HL = 'https://api.hyperliquid.xyz/info'
  const DEFAULTS = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE', 'ADA', 'SUI', 'HYPE', 'LINK', 'AVAX', 'LTC']
  const UNITS = [['apr', 'APR'], ['8h', '8h'], ['day', '1 day']]
  const SORTS = [['hot', 'Hottest'], ['high', 'Highest'], ['low', 'Lowest'], ['vol', 'Volume']]
  const LIQUID = 25e6 // 24h quote volume for "board edges"
  const POLL_MS = 60 * 1000
  const st = ctx.state || {}
  let unit = UNITS.some((u) => u[0] === st.unit) ? st.unit : 'apr'
  let sort = SORTS.some((s) => s[0] === st.sort) ? st.sort : 'hot'
  let side = st.side === 'short' ? 'short' : 'long'
  let size = Number.isFinite(st.size) && st.size > 0 ? st.size : 10000
  let custom = !!st.custom
  let source = 'binance' // binance | hl
  let all = new Map() // base -> { base, rate, h, mark, chg, vol, nextAt }
  let board = [] // bases
  let hist = new Map() // base -> { s:'load'|'ok'|'err', pts:[{t,r}] } r = 8h-equivalent rate (fraction)
  let storeOk = true
  let phase = 'loading'
  let errMsg = ''
  let loadedAt = 0
  let alive = true
  let busy = false
  let firstPaint = true
  let sheet = null // { kind:'coin', base } | { kind:'edit' }
  let heroShown = NaN
  let query = ''

  const aprOf = (c) => (c ? c.rate * (24 / c.h) * 365 * 100 : NaN)
  const valOf = (c) => (!c ? NaN : unit === 'apr' ? aprOf(c) : c.rate * ((unit === '8h' ? 8 : 24) / c.h) * 100)
  const fmtVal = (c) => (unit === 'apr' ? apr(valOf(c)) : rpct(valOf(c)))
  const unitLbl = () => (unit === 'apr' ? 'APR' : unit === '8h' ? 'per 8h' : 'per day')

  // ── Timers + one rAF loop (tweens only) ──────────────────────────────────
  let pollT = 0, tickT = 0, toastT = 0, settleT = 0
  let fng = null, fngAt = 0 // Fear & Greed reading for the crowd chip (an extra: absent when the fetch fails)
  function startTimers() {
    stopTimers()
    pollT = setInterval(() => { if (!ctx.paused && phase === 'ready') { load(false); if (Date.now() - fngAt > 30 * 60e3) loadFng() } }, POLL_MS)
    tickT = setInterval(() => { if (!ctx.paused) tick() }, 1000)
  }
  function stopTimers() { clearInterval(pollT); clearInterval(tickT); clearTimeout(settleT); pollT = tickT = settleT = 0 }
  const tweens = new Map()
  let raf = 0
  function loop(now) {
    raf = 0
    if (ctx.paused) { flushTweens(); return }
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)), p)
      if (p >= 1) tweens.delete(k)
    }
    if (tweens.size) raf = requestAnimationFrame(loop)
  }
  function tween(key, from, to, apply, dur = 900) {
    if (reduced || ctx.paused || !Number.isFinite(from) || from === to) { tweens.delete(key); apply(to, 1); return }
    tweens.set(key, { from, to, apply, dur, start: 0 })
    if (!raf) raf = requestAnimationFrame(loop)
  }
  function flushTweens() { for (const t of tweens.values()) t.apply(t.to, 1); tweens.clear(); if (raf) cancelAnimationFrame(raf); raf = 0 }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.fr{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.fr *{overflow-wrap:normal}
#root.fr svg{max-height:none!important;max-width:none!important}
#fr-app{position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#fr-app.light{--page:color-mix(in srgb,var(--tbg) 91%,#e6e0ff);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(40,20,120,.05),0 10px 28px -14px rgba(40,20,120,.24);--soft:color-mix(in srgb,var(--tx) 5%,transparent);--ac:#5b3df5;--acTx:#4c2fe0;--hot:#ea580c;--cool:#0891b2;--sheet:var(--tbg)}
#fr-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 92%,#fff);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(255,255,255,.06);--ac:#8b7bff;--acTx:#a597ff;--hot:#ff8a3d;--cool:#22d3ee;--sheet:color-mix(in srgb,var(--tbg) 88%,#fff)}
#fr-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#fr-app .hot{color:var(--hot)} #fr-app .cool{color:var(--cool)} #fr-app .flat{color:color-mix(in srgb,var(--tx) 60%,transparent)}
#fr-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#fr-app button:active{transform:scale(.96)}
#fr-app button:disabled{opacity:.4;cursor:default}
#fr-app .eyebrow.off{color:color-mix(in srgb,var(--tx) 50%,transparent)}
#fr-app .eyebrow.off .live{animation:none;background:currentColor}
#root.fr #fr-app .ib{min-width:44px;min-height:44px;width:44px;height:44px;border-radius:14px;display:grid;place-items:center;font-size:15px;background:var(--soft)}
#fr-app .ib.spin svg{animation:fr-rot .8s linear infinite}
#fr-app .top{display:flex;align-items:center;gap:8px;padding:12px 16px 8px;flex:0 0 auto}
#fr-app .top .tt{flex:1;min-width:0}
#fr-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--acTx);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fr-app .live{width:7px;height:7px;flex:0 0 7px;border-radius:50%;background:var(--ac);animation:fr-ping 2s ease-out infinite}
#fr-app h1{margin:2px 0 0;font-size:26px;font-weight:800;letter-spacing:-.03em;line-height:1.1;white-space:nowrap}
#fr-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 16px max(24px,env(safe-area-inset-bottom))}
#fr-app .card{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);padding:14px;margin-bottom:14px}
#fr-app h2{margin:0;font-size:15.5px;font-weight:780;letter-spacing:-.01em;white-space:nowrap}
/* hero: the tilt */
#fr-app .hero{position:relative;overflow:hidden;border-radius:26px;padding:16px 16px 14px;margin-bottom:14px;color:#fff;
  background:radial-gradient(90% 70% at 0% 100%,rgba(255,138,61,.45) 0%,transparent 60%),radial-gradient(90% 80% at 100% 0%,rgba(34,211,238,.38) 0%,transparent 60%),linear-gradient(160deg,#4a2ee8 0%,#3a1fb8 55%,#24127a 100%);box-shadow:0 18px 40px -20px rgba(74,46,232,.7)}
#fr-app.dark .hero{background:radial-gradient(90% 70% at 0% 100%,rgba(255,138,61,.22) 0%,transparent 60%),radial-gradient(90% 80% at 100% 0%,rgba(34,211,238,.18) 0%,transparent 60%),linear-gradient(160deg,#21175a 0%,#170f40 60%,#100a2c 100%);box-shadow:inset 0 0 0 1px rgba(139,123,255,.28)}
#fr-app .hero .hr1{display:flex;align-items:center;justify-content:space-between;gap:8px}
#fr-app .hero .lab{min-width:0;font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fr-app .mood{flex:0 0 auto;font-size:12.5px;font-weight:800;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.18);white-space:nowrap}
#fr-app .big{display:flex;align-items:baseline;gap:8px;margin-top:6px;white-space:nowrap}
#fr-app .big b{font-size:46px;font-weight:820;letter-spacing:-.045em;line-height:1}
#fr-app .big span{font-size:15px;font-weight:750;opacity:.8}
#fr-app .hero .sub{font-size:13.5px;font-weight:600;opacity:.86;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fr-app .tilt{display:block;width:100%;height:96px;margin:4px 0 2px;overflow:visible}
#fr-app .tilt .beam{transition:transform 1s cubic-bezier(.3,1.4,.4,1);transform-origin:50% 62px;transform-box:view-box}
#fr-app .hero .crowd{display:inline-block;max-width:100%;margin-top:8px;padding:5px 11px;border-radius:999px;font-size:12px;font-weight:700;background:rgba(255,255,255,.14);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fr-app .hero .crowd.hot{background:rgba(255,138,61,.95);color:#2a1200}
#fr-app .hero .crowd.cool{background:rgba(34,211,238,.95);color:#00262e}
#fr-app .hr3{display:flex;align-items:center;gap:12px;padding-top:12px;border-top:1px solid rgba(255,255,255,.16)}
#fr-app .cd{flex:1;min-width:0}
#fr-app .cd small{display:block;font-size:12px;font-weight:650;opacity:.78;white-space:nowrap}
#fr-app .cd b{display:block;font-size:20px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#fr-app .prog{height:5px;border-radius:5px;background:rgba(255,255,255,.18);overflow:hidden;margin-top:6px}
#fr-app .prog i{display:block;height:100%;border-radius:5px;background:linear-gradient(90deg,#c4b5ff,#fff)}
#fr-app .split{flex:0 0 auto;text-align:right}
#fr-app .split small{display:block;font-size:12px;font-weight:650;opacity:.78;white-space:nowrap}
#fr-app .split b{font-size:15px;font-weight:800;white-space:nowrap}
#fr-app .split .p{color:#ffc09a} #fr-app .split .n{color:#9ff0ff}
/* controls */
#fr-app .ctl{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:2px 2px 10px}
#fr-app .units{display:flex;gap:2px;padding:3px;border-radius:12px;background:var(--soft)}
#root.fr #fr-app .units button{min-height:32px;min-width:0;padding:0 10px;border-radius:9px;font-size:13px;font-weight:750;white-space:nowrap;color:color-mix(in srgb,var(--tx) 60%,transparent)}
#root.fr #fr-app .units button.on{background:var(--card);color:var(--acTx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#fr-app.dark .units button.on{background:color-mix(in srgb,var(--tbg) 78%,#fff)!important}
#fr-app .seg{display:flex;gap:6px;margin:0 -16px 4px;padding:2px 16px 10px;overflow-x:auto;scrollbar-width:none;touch-action:pan-x pan-y}
#root.fr #fr-app .seg{max-width:none!important}
#fr-app .seg::-webkit-scrollbar{display:none}
#root.fr #fr-app .seg button{flex:1 0 auto;min-height:38px;min-width:0;padding:0 14px;border-radius:999px;font-size:13.5px;font-weight:720;white-space:nowrap;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);color:color-mix(in srgb,var(--tx) 70%,transparent)}
#root.fr #fr-app .seg button.on{background:var(--ac);color:#fff;box-shadow:0 8px 18px -10px var(--ac)}
/* board */
#fr-app .list{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);padding:4px;margin-bottom:14px}
#root.fr #fr-app .row{display:flex;align-items:center;gap:10px;width:100%;min-height:60px;padding:8px 10px 8px 8px;border-radius:18px;text-align:left;position:relative;font-size:15px}
#fr-app .row + .row::before{content:"";position:absolute;top:0;left:52px;right:10px;height:1px;background:color-mix(in srgb,var(--tx) 7%,transparent)}
#fr-app .row:active{background:var(--soft)}
#fr-app .mono.m4{font-size:10.5px}
#fr-app .mono{width:36px;height:36px;flex:0 0 36px;border-radius:12px;display:grid;place-items:center;font-size:12px;font-weight:850;letter-spacing:-.02em;color:hsl(var(--hu) 75% 31%);background:hsl(var(--hu) 80% 50% / .14)}
#fr-app.dark .mono{color:hsl(var(--hu) 85% 72%);background:hsl(var(--hu) 70% 60% / .16)}
#fr-app .nm{flex:1 1 auto;min-width:0}
#fr-app .nm b{display:block;font-size:15.5px;font-weight:760;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fr-app .nm .iv,#fr-app .iv{display:inline-block;vertical-align:2px;margin:0 0 0 5px;overflow:visible;font-size:10.5px;font-weight:800;padding:1px 5px;border-radius:6px;background:var(--soft);color:color-mix(in srgb,var(--tx) 62%,transparent)}
#fr-app .nm .chg{font-style:normal}
#fr-app .nm span{display:block;font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
#fr-app .tape{flex:0 0 60px;width:60px;height:30px}
#fr-app .tape svg{display:block;width:60px;height:30px}
#fr-app .tape.ld{border-radius:8px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--tx) 9%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:fr-sh 1.3s linear infinite;height:22px}
#fr-app .rt{flex:0 0 auto;min-width:90px;text-align:right}
#fr-app .rt b{display:block;font-size:16.5px;font-weight:820;letter-spacing:-.02em;white-space:nowrap}
#fr-app .rt small{display:block;font-size:11.5px;font-weight:650;white-space:nowrap;margin-top:1px}
#fr-app .row.flash .rt b{animation:fr-flash .9s ease}
#fr-app .in{animation:fr-in .45s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0) * 30ms)}
/* edges */
#fr-app .edges .eh{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:8px}
#fr-app .edges .eh small{font-size:12px;font-weight:600;white-space:nowrap}
#fr-app .cols{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#fr-app .col h3{margin:0 0 4px;font-size:12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;white-space:nowrap}
#root.fr #fr-app .ed{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;min-height:44px;padding:0 10px;border-radius:13px;margin-top:5px;font-size:14px;text-align:left}
#fr-app .ed.hot{background:color-mix(in srgb,var(--hot) 11%,transparent)} #fr-app .ed.cool{background:color-mix(in srgb,var(--cool) 11%,transparent)}
#fr-app .ed b{font-weight:780;color:var(--tx);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#fr-app .ed span{font-weight:820;white-space:nowrap}
#fr-app .foot{text-align:center;font-size:12px;line-height:1.5;padding:2px 8px 8px}
#fr-app .note{display:flex;gap:8px;align-items:center;font-size:12.5px;font-weight:600;padding:9px 12px;border-radius:14px;margin-bottom:12px;background:color-mix(in srgb,var(--ac) 12%,transparent)}
#fr-app .note svg{flex:0 0 auto;color:var(--acTx)}
#root.fr #fr-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;min-width:44px;padding:0 20px;border-radius:16px;font-size:15.5px;font-weight:760;white-space:nowrap}
#fr-app .btn.pri{color:#fff;background:linear-gradient(135deg,#6d4dff,#4a2ee8);box-shadow:0 10px 22px -10px rgba(74,46,232,.8)}
#fr-app .btn.sec{background:var(--soft)}
#fr-app .btn.w{width:100%}
#root.fr #fr-app .link{min-height:36px;min-width:0;padding:0 4px;font-size:13.5px;font-weight:750;color:var(--acTx);white-space:nowrap}
#fr-app .empty{text-align:center;padding:22px 14px}
#fr-app .empty p{margin:4px 0 14px;font-size:14px;line-height:1.45}
/* skeleton & error */
#fr-app .sk{border-radius:22px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--tx) 10%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:fr-sh 1.3s linear infinite;margin-bottom:12px}
#fr-app .err{text-align:center;padding:48px 18px}
#fr-app .err .em{width:56px;height:56px;border-radius:18px;display:grid;place-items:center;margin:0 auto 12px;color:var(--acTx);background:color-mix(in srgb,var(--ac) 13%,transparent)}
#fr-app .err h3{margin:0 0 6px;font-size:18px;font-weight:780}
#fr-app .err p{margin:0 0 18px;font-size:14px;line-height:1.45}
/* sheet */
#fr-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end;visibility:hidden}
#fr-app .layer.vis{visibility:visible}
#fr-app .scrim{position:absolute;inset:0;background:rgba(12,6,40,.42);opacity:0;transition:opacity .28s}
#root.fr #fr-app .sheet{max-width:none!important;max-height:92%!important}
#fr-app .sheet{position:relative;width:100%;display:flex;flex-direction:column;overflow:hidden;background:var(--sheet);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#fr-app .sheet.tall{height:88%}
#fr-app .layer.open .scrim{opacity:1}
#fr-app .layer.open .sheet{transform:none}
#fr-app .sheet.drag{transition:none}
#fr-app .grab{display:flex;justify-content:center;padding:8px 0 4px;touch-action:none}
#fr-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#fr-app .shh{display:flex;align-items:center;gap:12px;padding:2px 16px 8px 18px;touch-action:none}
#fr-app .shh .mono{width:42px;height:42px;flex-basis:42px;border-radius:14px;font-size:13px}
#fr-app .shh .nm b{font-size:19px;font-weight:820}
#fr-app .shb{overflow:auto;overscroll-behavior:contain;padding:2px 18px 6px;min-height:0;flex:1 1 auto}
#fr-app .now{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
#fr-app .now b{font-size:38px;font-weight:820;letter-spacing:-.04em;white-space:nowrap;line-height:1.05}
#fr-app .now span{font-size:13.5px;font-weight:650;white-space:nowrap}
#fr-app .who{font-size:13.5px;font-weight:600;margin-top:4px}
#fr-app .readout{display:flex;justify-content:space-between;gap:8px;font-size:12.5px;font-weight:650;margin-top:14px;min-height:18px;white-space:nowrap}
#fr-app .readout b{font-weight:800}
#fr-app .hchart{position:relative;margin:4px -4px 2px;touch-action:pan-y;height:150px}
#root.fr #fr-app .hchart{max-width:none!important}
#fr-app .hchart svg{display:block;width:100%;height:150px}
#fr-app .hchart .ph{display:grid;place-items:center;height:150px;font-size:13.5px;font-weight:600;text-align:center}
#fr-app .axis{display:flex;justify-content:space-between;font-size:11.5px;font-weight:650;margin-bottom:12px}
#fr-app .kv{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px}
#fr-app .kv div{background:var(--soft);border-radius:14px;padding:9px 11px;min-width:0}
#fr-app .kv small{display:block;font-size:11.5px;font-weight:650;margin-bottom:2px;white-space:nowrap}
#fr-app .kv b{font-size:16px;font-weight:800;white-space:nowrap}
#fr-app .calc{border-radius:20px;padding:14px;margin-bottom:14px;background:color-mix(in srgb,var(--ac) 8%,transparent);border:1px solid color-mix(in srgb,var(--ac) 18%,transparent)}
#fr-app .calc h3{margin:0 0 10px;font-size:15px;font-weight:800}
#fr-app .crow{display:flex;gap:8px;align-items:center}
#fr-app .sides{display:flex;gap:2px;padding:3px;border-radius:13px;background:var(--soft);flex:0 0 auto}
#root.fr #fr-app .sides button{min-height:40px;min-width:0;padding:0 14px;border-radius:10px;font-size:14px;font-weight:780;white-space:nowrap;color:color-mix(in srgb,var(--tx) 60%,transparent)}
#root.fr #fr-app .sides button.on{background:var(--sheet);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.14)}
#fr-app .amt{flex:1;min-width:0;display:flex;align-items:center;gap:4px;height:46px;padding:0 12px;border-radius:13px;background:var(--sheet);border:1px solid color-mix(in srgb,var(--tx) 12%,transparent)}
#fr-app .amt span{font-size:17px;font-weight:700}
#root.fr #fr-app .amt input{flex:1;min-width:0;width:100%;min-height:0;height:40px;border:0;outline:0;background:none;color:var(--tx);font:inherit;font-size:17px;font-weight:750;padding:0}
#fr-app .out{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:10px}
#fr-app .out div{border-radius:13px;padding:8px 9px;background:var(--sheet);min-width:0}
#fr-app .out small{display:block;font-size:11px;font-weight:700;white-space:nowrap}
#fr-app .out b{display:block;font-size:15px;font-weight:820;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fr-app .calc p{margin:10px 0 0;font-size:12.5px;font-weight:600;line-height:1.4}
#fr-app .srch{display:flex;align-items:center;gap:8px;height:48px;padding:0 14px;border-radius:15px;background:var(--soft);margin:0 0 10px}
#fr-app .srch svg{flex:0 0 auto;opacity:.6}
#root.fr #fr-app .srch input{flex:1;min-width:0;min-height:0;height:44px;border:0;outline:0;background:none;color:var(--tx);font:inherit;font-size:17px;font-weight:600;padding:0}
#fr-app .pick{display:flex;align-items:center;gap:10px;padding:6px 0;min-height:56px}
#fr-app .pick + .pick{border-top:1px solid color-mix(in srgb,var(--tx) 7%,transparent)}
#fr-app .pick .mono{width:32px;height:32px;flex-basis:32px;border-radius:10px;font-size:11px}
#fr-app .pick .mono.m4{font-size:9px;letter-spacing:-.03em}
#fr-app .pick .rt{min-width:70px}
#fr-app .pick .rt b{font-size:14.5px}
#root.fr #fr-app .tg{min-width:44px;min-height:44px;width:44px;height:44px;border-radius:14px;display:grid;place-items:center;background:var(--soft);color:var(--acTx)}
#root.fr #fr-app .tg.on{background:var(--ac);color:#fff}
#fr-app .tg.pop{animation:fr-pop .4s cubic-bezier(.2,.9,.3,1.4)}
#fr-app .shh .grow{flex:1;min-width:0}
/* toast */
#fr-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;min-height:50px;border-radius:16px;background:color-mix(in srgb,var(--tx) 92%,var(--tbg));color:var(--tbg);font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.25);transform:translateY(20px);opacity:0;transition:transform .28s cubic-bezier(.2,.9,.25,1),opacity .2s;pointer-events:none}
#fr-app .toast.show{transform:none;opacity:1;pointer-events:auto}
#fr-app .toast span{flex:1;min-width:0}
#root.fr #fr-app .toast button{min-height:38px;min-width:0;padding:0 14px;border-radius:12px;font-size:14px;font-weight:800;color:#b8a9ff;white-space:nowrap}
#fr-app.dark .toast button{color:#4c2fe0}
@keyframes fr-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes fr-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes fr-rot{to{transform:rotate(360deg)}}
@keyframes fr-pop{0%{transform:scale(.7)}60%{transform:scale(1.18)}100%{transform:none}}
@keyframes fr-flash{0%{opacity:.35;transform:translateY(-3px)}100%{opacity:1;transform:none}}
@keyframes fr-ping{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--ac) 55%,transparent)}80%,100%{box-shadow:0 0 0 7px transparent}}
#fr-app .big.e b{font-size:30px;letter-spacing:-.03em;opacity:.92}
#fr-app.idle *,#fr-app.idle *::before{animation-play-state:paused!important}
@media (max-width:374px){#root.fr #fr-app .seg button{padding:0 11px;font-size:13px}#root.fr #fr-app .ed{padding:0 8px;font-size:13px}#fr-app .nm .chg{display:none}#fr-app .tape,#fr-app .tape svg{width:52px;flex-basis:52px}#fr-app .row .rt{min-width:86px}#root.fr #fr-app .row{gap:8px}#fr-app .big b{font-size:40px}#fr-app h1{font-size:24px}#root.fr #fr-app .sides button{padding:0 10px}}
@media (prefers-reduced-motion:reduce){#fr-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'fr-app'
  root.append(style, app)

  function applyTheme() {
    const c = ctx.theme?.colors || {}
    const dark = !!ctx.theme?.dark
    app.className = (dark ? 'dark' : 'light') + (ctx.paused ? ' idle' : '')
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()

  const topHtml = (spin) => `
    <div class="top"><div class="tt"><div class="eyebrow${phase === 'error' ? ' off' : ''}"><i class="live"></i><span data-src>${source === 'hl' ? 'Hyperliquid perps' : 'Binance perps'} · ${phase === 'error' ? 'offline' : 'live'}</span></div><h1>Funding Rates</h1></div>
      <button class="ib" data-act="edit" aria-label="Edit coins"${phase === 'ready' ? '' : ' disabled'}>${svgI(I.edit, 20)}</button>
      <button class="ib${spin ? ' spin' : ''}" data-act="refresh" aria-label="Refresh">${svgI(I.refresh, 19)}</button></div>`

  // Skeleton BEFORE the first await
  app.innerHTML = topHtml(true) + `
    <div class="scroll" aria-busy="true">
      <div class="sk" style="height:282px;border-radius:26px"></div>
      <div class="sk" style="height:38px;border-radius:999px"></div>
      ${Array.from({ length: 7 }, () => '<div class="sk" style="height:58px;border-radius:18px;margin-bottom:8px"></div>').join('')}
    </div>`

  // ── Data ──────────────────────────────────────────────────────────────────
  async function http(opts) {
    let res
    try { res = await ctx.data.http({ timeoutMs: 12000, ...opts }) } catch (e) { throw new Error(e?.message || 'The request failed.') }
    return res || { status: 0, data: null }
  }
  function friendly(status, who) {
    if (status === 429 || status === 418) return `${who} is rate-limiting requests right now. Give it a minute and try again.`
    if (status >= 500) return `${who} is having trouble (error ${status}). Try again shortly.`
    return `${who} answered with an unexpected status (${status}).`
  }
  const baseOf = (sym) => sym.slice(0, -4)
  async function loadBinance() {
    const [pi, tk, fi] = await Promise.all([
      http({ url: `${BN}/fapi/v1/premiumIndex`, cacheSeconds: 30 }),
      http({ url: `${BN}/fapi/v1/ticker/24hr`, cacheSeconds: 30 }).catch(() => null),
      http({ url: `${BN}/fapi/v1/fundingInfo`, cacheSeconds: 3600 }).catch(() => null)
    ])
    if (pi.status === 451 || pi.status === 403) return 'blocked'
    if (pi.status !== 200 || !Array.isArray(pi.data)) throw new Error(pi.status === 200 ? 'Binance sent data in an unexpected shape.' : friendly(pi.status, 'Binance'))
    const ivh = new Map()
    if (fi?.status === 200 && Array.isArray(fi.data)) for (const r of fi.data) if (r?.symbol && num(r.fundingIntervalHours) > 0) ivh.set(r.symbol, num(r.fundingIntervalHours))
    const tks = new Map()
    if (tk?.status === 200 && Array.isArray(tk.data)) for (const r of tk.data) if (r?.symbol) tks.set(r.symbol, r)
    const out = new Map()
    for (const r of pi.data) {
      const sym = r?.symbol
      if (typeof sym !== 'string' || !/^[A-Z0-9]{2,}USDT$/.test(sym)) continue
      const rate = num(r.lastFundingRate), mark = num(r.markPrice)
      if (!Number.isFinite(rate) || !(mark > 0)) continue
      const t = tks.get(sym)
      if (tks.size && !t) continue // listed in premiumIndex but not trading (delisted)
      out.set(baseOf(sym), { base: baseOf(sym), sym, rate, h: ivh.get(sym) || 8, mark, chg: t ? num(t.priceChangePercent) : NaN, vol: t ? num(t.quoteVolume) : NaN, nextAt: num(r.nextFundingTime) })
    }
    if (!out.size) throw new Error('Binance returned no perpetual markets.')
    return out
  }
  async function loadHl() {
    const res = await http({ url: HL, method: 'POST', body: JSON.stringify({ type: 'metaAndAssetCtxs' }), headers: { 'content-type': 'application/json' } })
    if (res.status !== 200 || !Array.isArray(res.data)) throw new Error(res.status === 200 ? 'Hyperliquid sent data in an unexpected shape.' : friendly(res.status, 'Hyperliquid'))
    const [meta, ctxs] = res.data
    const uni = meta?.universe || []
    const nextHour = Math.ceil((Date.now() + 1) / 3600e3) * 3600e3
    const out = new Map()
    uni.forEach((u, i) => {
      const c = ctxs?.[i]
      if (!u?.name || u.isDelisted || !c) return
      const rate = num(c.funding), mark = num(c.markPx), prev = num(c.prevDayPx)
      if (!Number.isFinite(rate) || !(mark > 0)) return
      const base = String(u.name).replace(/^k(?=[A-Z])/, '1000')
      out.set(base, { base, sym: u.name, rate, h: 1, mark, chg: prev > 0 ? (mark / prev - 1) * 100 : NaN, vol: num(c.dayNtlVlm), nextAt: nextHour })
    })
    if (!out.size) throw new Error('Hyperliquid returned no perpetual markets.')
    return out
  }
  async function load(manual) {
    if (busy) return
    busy = true
    paintBusy(true)
    try {
      let m
      if (source === 'binance') {
        try { m = await loadBinance() } catch (e) {
          // Binance down or unreachable before anything is on screen: try the other venue
          // rather than showing an error; keep Binance's message if that fails too.
          if (phase === 'ready') throw e
          try { m = await loadHl() } catch { throw e }
          source = 'hl'; hist.clear()
        }
      } else m = await loadHl()
      if (m === 'blocked') { source = 'hl'; hist.clear(); m = await loadHl() }
      if (!alive) return
      const old = all
      all = m
      loadedAt = Date.now()
      const wasReady = phase === 'ready'
      phase = 'ready'
      if (!board.length && (!custom || !storeOk)) board = DEFAULTS.filter((b) => all.has(b))
      if (!wasReady || firstPaint) paint()
      else refreshLive(old)
      if (manual && wasReady) toast('Rates updated')
      loadHists(false)
    } catch (e) {
      if (!alive) return
      if (phase === 'ready') { if (manual) toast((e.message || 'Could not refresh.') + ' Showing the last rates.') }
      else { phase = 'error'; errMsg = e.message || 'Something went wrong.'; paint() }
    } finally {
      busy = false
      if (alive) paintBusy(false)
    }
  }
  function histCacheSecs(c) {
    const left = Math.round(((c?.nextAt || 0) - Date.now()) / 1000)
    return Math.max(30, Math.min(900, Number.isFinite(left) ? left : 900))
  }
  // History normalised to 8h buckets: each point r is the summed funding over an 8h window
  async function fetchHist(base) {
    const c = all.get(base)
    if (!c) throw new Error('Unknown market.')
    let rows = []
    if (source === 'binance') {
      const lim = Math.min(1000, Math.round((30 * 24) / c.h))
      const res = await http({ url: `${BN}/fapi/v1/fundingRate?symbol=${encodeURIComponent(c.sym)}&limit=${lim}`, cacheSeconds: histCacheSecs(c) })
      if (res.status !== 200 || !Array.isArray(res.data)) throw new Error(res.status === 200 ? 'Unexpected history format.' : friendly(res.status, 'Binance'))
      rows = res.data.map((r) => ({ t: num(r.fundingTime), r: num(r.fundingRate) }))
    } else {
      const res = await http({ url: HL, method: 'POST', body: JSON.stringify({ type: 'fundingHistory', coin: c.sym, startTime: Date.now() - 20 * 864e5 }), headers: { 'content-type': 'application/json' } })
      if (res.status !== 200 || !Array.isArray(res.data)) throw new Error(res.status === 200 ? 'Unexpected history format.' : friendly(res.status, 'Hyperliquid'))
      rows = res.data.map((r) => ({ t: num(r.time), r: num(r.fundingRate) }))
    }
    const B = 8 * 3600e3, buckets = new Map()
    for (const x of rows) {
      if (!Number.isFinite(x.t) || !Number.isFinite(x.r)) continue
      // window end; settlement stamps carry a few ms of jitter past the hour, so allow 60s
      const k = Math.floor((x.t - 60e3) / B) * B + B
      buckets.set(k, (buckets.get(k) || 0) + x.r)
    }
    // A window that has not closed yet (4h / 1h markets) holds only part of its settlements:
    // drop it so the last bar and the 24h average are not understated.
    const now = Date.now()
    return [...buckets].filter(([t]) => t <= now + 60e3).sort((a, b) => a[0] - b[0]).map(([t, r]) => ({ t, r }))
  }
  async function loadHist(base, force) {
    const h = hist.get(base)
    if (h && !force && (h.s === 'load' || (h.s === 'ok' && Date.now() - h.at < 10 * 60e3))) return
    hist.set(base, { s: 'load', pts: h?.pts || [], at: 0 })
    if (!h?.pts?.length) paintTape(base)
    try {
      const pts = await fetchHist(base)
      if (!alive) return
      hist.set(base, { s: 'ok', pts, at: Date.now() })
    } catch (e) {
      if (!alive) return
      hist.set(base, { s: 'err', pts: h?.pts || [], at: 0, msg: e.message })
    }
    paintTape(base)
    if (sheet?.kind === 'coin' && sheet.base === base) renderCoinSheet(true)
  }
  async function loadHists(force) {
    const q = board.slice()
    const worker = async () => { while (q.length && alive) await loadHist(q.shift(), force) }
    await Promise.all([worker(), worker(), worker(), worker()])
  }

  // ── Store ─────────────────────────────────────────────────────────────────
  async function loadStore() {
    try {
      const rows = await ctx.store.list()
      const keys = (Array.isArray(rows) ? rows : []).filter((r) => typeof r?.key === 'string' && r.key.startsWith('coin:') && r.value)
        .sort((a, b) => (num(a.value.at) || 0) - (num(b.value.at) || 0)).map((r) => r.key.slice(5))
      if (keys.length) { board = [...new Set(keys)]; custom = true }
      else if (custom) board = []
      storeOk = true
    } catch { storeOk = false }
  }
  async function persistDefaults() {
    if (custom) return true
    const now = Date.now()
    try {
      await Promise.all(board.map((b, i) => ctx.store.put('coin:' + b, { at: now - (board.length - i) })))
      custom = true
      ctx.setState({ custom: true })
      return true
    } catch { return false }
  }
  async function addCoin(base) {
    if (board.includes(base)) return
    if (!(await persistDefaults())) { toast("Couldn't save your board. Try again."); return }
    board.push(base)
    refreshBoard(); refreshEdit(base)
    try { await ctx.store.put('coin:' + base, { at: Date.now() }) } catch { board = board.filter((b) => b !== base); refreshBoard(); refreshEdit(); toast(`Couldn't add ${base}. Try again.`); return }
    loadHist(base)
  }
  async function removeCoin(base, undoable = true) {
    if (!board.includes(base)) return
    if (!(await persistDefaults())) { toast("Couldn't save your board. Try again."); return }
    const prev = board.slice()
    board = board.filter((b) => b !== base)
    refreshBoard(); refreshEdit(base)
    try { await ctx.store.delete('coin:' + base) } catch { board = prev; refreshBoard(); refreshEdit(); toast(`Couldn't remove ${base}. Try again.`); return }
    if (undoable) toast(`${base} removed from your board`, 'Undo', () => addCoin(base))
  }
  async function resetBoard() {
    const prev = board.slice()
    try {
      await Promise.all(prev.map((b) => ctx.store.delete('coin:' + b)))
      custom = false
      ctx.setState({ custom: false })
      board = DEFAULTS.filter((b) => all.has(b))
      refreshBoard(); refreshEdit(); loadHists(false)
      toast('Board reset to the majors')
    } catch { toast("Couldn't reset the board. Try again.") }
  }

  // ── Derived ───────────────────────────────────────────────────────────────
  const coins = () => board.map((b) => all.get(b)).filter(Boolean)
  function sorted() {
    const a = coins()
    if (sort === 'hot') a.sort((x, y) => Math.abs(aprOf(y)) - Math.abs(aprOf(x)))
    else if (sort === 'high') a.sort((x, y) => aprOf(y) - aprOf(x))
    else if (sort === 'low') a.sort((x, y) => aprOf(x) - aprOf(y))
    else a.sort((x, y) => (y.vol || 0) - (x.vol || 0))
    return a
  }
  function boardAvg() {
    const a = coins()
    if (!a.length) return NaN
    let w = 0, s = 0
    for (const c of a) { const v = c.vol > 0 ? c.vol : 0; w += v; s += aprOf(c) * v }
    return w > 0 ? s / w : a.reduce((t, c) => t + aprOf(c), 0) / a.length
  }
  function mood(v) {
    if (!Number.isFinite(v)) return ['Empty board', '']
    if (v <= -15) return ['Shorts squeezed', 'Shorts pay longs heavily']
    if (v < -2) return ['Shorts paying', 'Shorts pay longs']
    if (v < 3) return ['Flat', 'Barely anyone pays']
    if (v < 16) return ['Normal', 'Longs pay shorts']
    if (v < 35) return ['Elevated', 'Longs pay shorts, leverage building']
    return ['Overheated', 'Longs pay shorts heavily']
  }
  const hue = (s) => { if (s === 'BTC') return 30; if (s === 'ETH') return 235; let h = 7; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360; return h }
  const mono = (b) => { const t = b.replace(/^1000+/, '').slice(0, 4); return `<span class="mono${t.length > 3 ? ' m4' : ''}" style="--hu:${hue(b)}" aria-hidden="true">${esc(t)}</span>` }
  const nextSettle = () => {
    const a = coins()
    const pick = all.get('BTC') || a[0] || all.values().next().value
    return pick ? { at: pick.nextAt, h: pick.h } : null
  }

  // ── Painting ──────────────────────────────────────────────────────────────
  function paint() {
    const stagger = firstPaint
    firstPaint = false
    if (phase === 'error') {
      app.innerHTML = topHtml(false) + `<div class="scroll"><div class="err" role="alert"><div class="em">${svgI(I.alert, 26)}</div>
        <h3>Couldn't load funding rates</h3><p class="mut">${esc(errMsg)}</p>
        <button class="btn pri" data-act="retry">${svgI(I.refresh, 18)} Retry</button></div></div>${layerHtml()}<div class="toast" role="status"></div>`
      return
    }
    const sc = app.querySelector('.scroll')?.scrollTop || 0
    app.innerHTML = topHtml(busy) + `<div class="scroll">
      ${storeOk ? '' : `<div class="note">${svgI(I.alert, 17)}<span>Your saved board couldn't be loaded, showing the majors.</span><button class="link" data-act="restore">Retry</button></div>`}
      ${source === 'hl' ? `<div class="note">${svgI(I.bolt, 17)}<span>Binance isn't answering from here, so these are live Hyperliquid rates (hourly funding).</span></div>` : ''}
      <div data-hero>${heroHtml()}</div>
      <div class="ctl"><h2>Your board</h2><div class="units" role="tablist" aria-label="Rate unit">${UNITS.map(([k, l]) => `<button role="tab" data-unit="${k}" class="${k === unit ? 'on' : ''}" aria-selected="${k === unit}">${l}</button>`).join('')}</div></div>
      <div class="seg" role="tablist" aria-label="Sort">${SORTS.map(([k, l]) => `<button role="tab" data-sort="${k}" class="${k === sort ? 'on' : ''}" aria-selected="${k === sort}">${l}</button>`).join('')}</div>
      <div class="list" data-list>${listHtml(stagger)}</div>
      <div data-edges>${edgesHtml()}</div>
      <div class="foot mut" data-foot>${footHtml()}</div>
    </div>${layerHtml()}<div class="toast" role="status"></div>`
    app.querySelector('.scroll').scrollTop = sc
    heroAnim(true)
    tick()
  }
  function heroHtml() {
    const v = boardAvg(), [m, sub] = mood(v)
    const a = coins(), pos = a.filter((c) => c.rate > 0).length, neg = a.filter((c) => c.rate < 0).length
    return `<div class="hero">
      <div class="hr1"><span class="lab">Board funding</span><span class="mood" data-mood>${esc(m)}</span></div>
      ${a.length ? `<div class="big"><b data-avg>${apr(Number.isFinite(heroShown) ? heroShown : v)}</b><span>APR</span></div>` : '<div class="big e"><b>Nothing to weigh</b></div>'}
      <div class="sub" data-sub>${a.length ? esc(sub) + ' · ' + a.length + (a.length === 1 ? ' coin' : ' coins') : 'Add coins to see who is paying'}</div>
      ${crowdHtml()}
      ${tiltSvg()}
      <div class="hr3"><div class="cd"><small data-cdl>Next funding settlement</small><b data-cd>—</b><div class="prog"><i data-prog style="width:0%"></i></div></div>
        <div class="split"><small>Who pays, by coin</small><b><span class="p">Longs ${pos}</span> · <span class="n">Shorts ${neg}</span></b></div></div>
    </div>`
  }
  // Sentiment next to the tilt: longs paying while the crowd is greedy (or shorts paying while it is
  // fearful) is the classic crowded trade. Fear & Greed is alternative.me's index, keyless.
  function crowdHtml() {
    if (!fng) return ''
    const v = boardAvg(), side = Number.isFinite(v) ? Math.sign(v) : 0
    let cls = '', msg = `Fear & Greed ${fng.v} · ${fng.c}`
    if (side > 0 && fng.v >= 70) { cls = 'hot'; msg = `Crowded long: longs pay while greed is ${fng.v}` }
    else if (side < 0 && fng.v <= 30) { cls = 'cool'; msg = `Crowded short: shorts pay while fear is ${fng.v}` }
    return `<div class="crowd ${cls}" title="Crypto Fear & Greed Index (alternative.me)">${esc(msg)}</div>`
  }
  async function loadFng() {
    fngAt = Date.now() // throttle retries too
    try {
      const r = await ctx.data.http({ url: 'https://api.alternative.me/fng/?limit=1', cacheSeconds: 1800 })
      const d = r.data?.data?.[0], v = Number(d?.value)
      if (!alive || r.status !== 200 || !Number.isFinite(v)) return
      fng = { v, c: String(d.value_classification || '') }
      refreshBoard()
    } catch { /* the chip is an extra: without it the board is unchanged */ }
  }
  function tiltSvg() {
    return `<svg class="tilt" viewBox="0 0 320 96" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <defs><linearGradient id="fr-bm" x1="0" x2="1"><stop offset="0" stop-color="#ffb37a"/><stop offset=".5" stop-color="#fff"/><stop offset="1" stop-color="#8fefff"/></linearGradient></defs>
      <path d="M40 88 A120 120 0 0 1 280 88" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="1" stroke-dasharray="2 5"/>
      <path d="M160 64 L146 88 L174 88 Z" fill="rgba(255,255,255,.88)"/>
      <line x1="40" y1="88.5" x2="280" y2="88.5" stroke="rgba(255,255,255,.18)" stroke-width="1"/>
      <g class="beam" data-beam>
        <rect x="26" y="59.5" width="268" height="5" rx="2.5" fill="url(#fr-bm)"/>
        <g transform="translate(58 62)"><rect x="-34" y="-30" width="68" height="24" rx="12" fill="rgba(255,138,61,.95)"/><text x="0" y="-13.5" text-anchor="middle" font-size="11.5" font-weight="800" fill="#2a1200" letter-spacing=".06em">LONGS</text></g>
        <g transform="translate(262 62)"><rect x="-36" y="-30" width="72" height="24" rx="12" fill="rgba(34,211,238,.95)"/><text x="0" y="-13.5" text-anchor="middle" font-size="11.5" font-weight="800" fill="#00262e" letter-spacing=".06em">SHORTS</text></g>
        <circle cx="160" cy="62" r="5" fill="#fff"/><circle cx="160" cy="62" r="2" fill="#4a2ee8"/>
      </g>
    </svg>`
  }
  // Crowded (paying) side dips: longs pay -> left end goes down
  const tiltDeg = (v) => (Number.isFinite(v) ? -Math.max(-11, Math.min(11, (v / 24) * 11)) : 0)
  let beamDeg = 0
  function heroAnim(fromZero) {
    const v = boardAvg()
    const beam = app.querySelector('[data-beam]'), el = app.querySelector('[data-avg]')
    if (beam) {
      // Start from the angle on screen (0 on first paint), force a style flush, then set the
      // target so the CSS transition swings the beam. No rAF needed.
      if (!reduced && !ctx.paused) { beam.style.transform = `rotate(${fromZero ? 0 : beamDeg}deg)`; void beam.getBoundingClientRect() }
      beamDeg = tiltDeg(v)
      beam.style.transform = `rotate(${beamDeg}deg)`
    }
    if (el && Number.isFinite(v)) {
      const from = Number.isFinite(heroShown) ? heroShown : fromZero ? 0 : v
      tween('hero', from, v, (x) => { heroShown = x; if (el.isConnected) el.textContent = apr(x) })
    }
  }
  function tapeSvg(base, w = 60, hgt = 30) {
    const h = hist.get(base)
    if (!h || (h.s === 'load' && !h.pts.length)) return null
    const pts = h.pts.slice(-21)
    if (!pts.length) return `<svg viewBox="0 0 ${w} ${hgt}" width="${w}" height="${hgt}"><line x1="2" x2="${w - 2}" y1="${hgt / 2}" y2="${hgt / 2}" stroke="currentColor" stroke-opacity=".25" stroke-dasharray="2 3"/></svg>`
    const max = Math.max(0.0002, ...pts.map((p) => Math.abs(p.r)))
    const mid = hgt / 2, bw = w / 21
    let s = ''
    pts.forEach((p, i) => {
      const x = w - (pts.length - i) * bw + bw * 0.18
      const bh = Math.max(1.2, (Math.abs(p.r) / max) * (mid - 1.5))
      const col = p.r >= 0 ? 'var(--hot)' : 'var(--cool)'
      s += `<rect x="${x.toFixed(1)}" y="${(p.r >= 0 ? mid - bh : mid).toFixed(1)}" width="${(bw * 0.64).toFixed(1)}" height="${bh.toFixed(1)}" rx="1" fill="${col}" opacity="${(0.45 + 0.55 * (i / pts.length)).toFixed(2)}"/>`
    })
    return `<svg viewBox="0 0 ${w} ${hgt}" width="${w}" height="${hgt}" aria-hidden="true"><line x1="0" x2="${w}" y1="${mid}" y2="${mid}" stroke="currentColor" stroke-opacity=".18"/>${s}</svg>`
  }
  function rowHtml(c, i, stagger) {
    const t = tapeSvg(c.base)
    const v = valOf(c)
    const ch = Number.isFinite(c.chg) ? `${sign(c.chg)}${N1.format(Math.abs(c.chg))}%` : ''
    return `<button class="row${stagger ? ' in' : ''}" style="--i:${i}" data-open="${esc(c.base)}" aria-label="${esc(c.base)} funding ${esc(fmtVal(c))} ${unitLbl()}">
      ${mono(c.base)}
      <span class="nm"><b>${esc(c.base)}${c.h !== (source === 'hl' ? 1 : 8) ? `<span class="iv">${c.h}h</span>` : ''}</b><span class="mut">${price(c.mark)}${ch ? '<i class="chg"> · ' + ch + '</i>' : ''}</span></span>
      <span class="tape${t ? '' : ' ld'}" data-tape="${esc(c.base)}">${t || ''}</span>
      <span class="rt"><b class="${dir(aprOf(c))}" data-v>${esc(fmtVal(c))}</b><small class="mut">${unit === 'apr' ? rpct(c.rate * 100) + ' / ' + c.h + 'h' : unitLbl()}</small></span>
    </button>`
  }
  function listHtml(stagger) {
    const a = sorted()
    if (!a.length) return `<div class="empty"><h2>Your board is empty</h2><p class="mut">Pick a few perpetuals to follow, or start from the majors in one tap.</p>
      <button class="btn pri" data-act="reset">${svgI(I.bolt, 18)} Use the majors</button><div style="height:8px"></div><button class="link" data-act="edit">Browse all perps</button></div>`
    return a.map((c, i) => rowHtml(c, i, stagger)).join('')
  }
  function edgesHtml() {
    const liq = [...all.values()].filter((c) => c.vol >= (source === 'hl' ? 5e6 : LIQUID))
    if (liq.length < 6) return ''
    liq.sort((a, b) => aprOf(b) - aprOf(a))
    const hi = liq.filter((c) => c.rate > 0).slice(0, 3), lo = liq.filter((c) => c.rate < 0).slice(-3).reverse()
    const none = (k) => `<p class="mut" style="font-size:13px;margin:8px 2px 0">No liquid perp ${k} right now.</p>`
    const ed = (c, k) => `<button class="ed ${k}" data-open="${esc(c.base)}"><b>${esc(c.base)}</b><span class="${k}">${apr(aprOf(c))}</span></button>`
    return `<div class="card edges"><div class="eh"><h2>Market extremes</h2><small class="mut">all liquid perps · APR</small></div>
      <div class="cols"><div class="col"><h3 class="hot">Longs pay most</h3>${hi.length ? hi.map((c) => ed(c, 'hot')).join('') : none('has longs paying')}</div>
      <div class="col"><h3 class="cool">Shorts pay most</h3>${lo.length ? lo.map((c) => ed(c, 'cool')).join('') : none('has shorts paying')}</div></div></div>`
  }
  function footHtml() {
    const venue = source === 'hl' ? 'Hyperliquid perpetuals' : 'Binance USDⓈ-M perpetuals'
    return `${venue} · updated <span data-stamp>${loadedAt ? ago(loadedAt) : '—'}</span><br>Live rate for the next settlement. Annualised = rate × settlements per year, before compounding.<br><button class="link" data-act="edit">Edit coins</button>`
  }
  function paintBusy(on) {
    const b = app.querySelector('[data-act=refresh]')
    if (b) b.classList.toggle('spin', !!on)
  }
  function paintTape(base) {
    const el = app.querySelector(`[data-tape="${CSS.escape(base)}"]`)
    if (!el) return
    const t = tapeSvg(base)
    el.classList.toggle('ld', !t)
    el.innerHTML = t || ''
  }
  function refreshLive(old) {
    const hero = app.querySelector('[data-hero]')
    if (hero) { hero.innerHTML = heroHtml(); heroAnim(false) }
    refreshList()
    for (const c of coins()) {
      const o = old.get(c.base)
      if (o && o.rate !== c.rate) app.querySelector(`.row[data-open="${CSS.escape(c.base)}"]`)?.classList.add('flash')
    }
    const e = app.querySelector('[data-edges]'); if (e) e.innerHTML = edgesHtml()
    const f = app.querySelector('[data-foot]'); if (f) f.innerHTML = footHtml()
    if (sheet?.kind === 'coin') renderCoinSheet(true)
    if (sheet?.kind === 'edit') refreshEdit()
    tick()
  }
  function refreshList() { const l = app.querySelector('[data-list]'); if (l) l.innerHTML = listHtml(false) }
  function refreshBoard() {
    if (phase !== 'ready') return
    const hero = app.querySelector('[data-hero]')
    if (hero) { hero.innerHTML = heroHtml(); heroAnim(false) }
    refreshList(); tick()
  }
  function tick() {
    const s = app.querySelector('[data-stamp]'); if (s && loadedAt) s.textContent = ago(loadedAt)
    const ns = nextSettle()
    const cd = app.querySelector('[data-cd]'), pg = app.querySelector('[data-prog]')
    if (!ns || !cd) return
    const left = ns.at - Date.now()
    cd.textContent = left > 0 ? `in ${clock(left)}` : 'Settling now…'
    const cl = app.querySelector('[data-cdl]'); if (cl) cl.textContent = `Next funding · ${TIME.format(ns.at)}`
    if (pg) pg.style.width = `${Math.max(0, Math.min(100, 100 - (left / (ns.h * 3600e3)) * 100)).toFixed(1)}%`
    if (left <= 0 && !settleT && phase === 'ready') settleT = setTimeout(() => { settleT = 0; for (const h of hist.values()) h.at = 0; load(false) }, 20000)
    const sc = app.querySelector('[data-scd]')
    if (sc && sheet?.kind === 'coin') { const c = all.get(sheet.base); if (c) sc.textContent = c.nextAt > Date.now() ? 'settles in ' + clock(c.nextAt - Date.now()) : 'settling now' }
  }

  // ── Sheets ────────────────────────────────────────────────────────────────
  const layerHtml = () => `<div class="layer" aria-hidden="true"><div class="scrim" data-act="close"></div><div class="sheet" role="dialog" aria-modal="true"></div></div>`
  function avgApr(pts, n) { const a = pts.slice(-n); return a.length ? (a.reduce((s, p) => s + p.r, 0) / a.length) * 3 * 365 * 100 : NaN }
  function renderCoinSheet(refreshOnly) {
    const c = all.get(sheet?.base)
    const sh = app.querySelector('.sheet')
    if (!c || !sh) return
    const h = hist.get(c.base) || { s: 'load', pts: [] }
    const pts = h.pts
    const a = aprOf(c)
    const on = board.includes(c.base)
    const pos = pts.length ? Math.round((pts.filter((p) => p.r > 0).length / pts.length) * 100) : NaN
    const days = pts.length ? Math.max(1, Math.round((pts[pts.length - 1].t - pts[0].t) / 864e5)) : 0
    const body = `
      <div class="now"><b class="${dir(a)}">${apr(a)}</b><span class="mut">APR · ${rpct(c.rate * 100)} every ${c.h}h</span></div>
      <div class="who mut">${c.rate > 0 ? 'Longs pay shorts' : c.rate < 0 ? 'Shorts pay longs' : 'Nobody pays'} · <span data-scd>${c.nextAt > Date.now() ? 'settles in ' + clock(c.nextAt - Date.now()) : 'settling now'}</span></div>
      <div class="readout mut" data-readout><span>${days ? `Last ${days} days · per 8h window` : 'Funding history'}</span><b>${pts.length ? 'Drag to inspect' : ''}</b></div>
      <div class="hchart" data-chart>${histChart(pts, h)}</div>
      <div class="axis mut">${pts.length ? `<span>${DATE.format(pts[0].t)}</span><span>${DATE.format(pts[pts.length - 1].t)}</span>` : ''}</div>
      <div class="kv">
        <div><small class="mut">Last 24h avg</small><b class="${dir(avgApr(pts, 3))}">${apr(avgApr(pts, 3))}</b></div>
        <div><small class="mut">7-day avg</small><b class="${dir(avgApr(pts, 21))}">${apr(avgApr(pts, 21))}</b></div>
        <div><small class="mut">${days >= 28 ? '30-day' : days ? days + '-day' : 'Period'} avg</small><b class="${dir(avgApr(pts, 999))}">${apr(avgApr(pts, 999))}</b></div>
        <div><small class="mut">Longs paid</small><b>${Number.isFinite(pos) ? pos + '% of windows' : '—'}</b></div>
      </div>
      <div class="calc" data-calc>${calcHtml(c)}</div>
      <div class="kv"><div><small class="mut">Mark price</small><b>${price(c.mark)}</b></div><div><small class="mut">24h volume</small><b>${c.vol > 0 ? USDC.format(c.vol) : '—'}</b></div></div>
      <button class="btn ${on ? 'sec' : 'pri'} w" data-act="${on ? 'remove' : 'add'}" data-base="${esc(c.base)}">${svgI(on ? I.x : I.plus, 18)} ${on ? 'Remove from board' : 'Add to board'}</button>
      <div style="height:6px"></div>`
    if (refreshOnly && sh.querySelector('.shb')) {
      const b = sh.querySelector('.shb'), top = b.scrollTop
      if (document.activeElement?.closest?.('[data-calc]')) { // typing a size: only refresh the result
        const o = b.querySelector('[data-out]'); if (o) o.innerHTML = outHtml(c)
        return
      }
      b.innerHTML = body
      b.scrollTop = top
      return
    }
    sh.className = 'sheet'
    sh.setAttribute('aria-label', `${c.base} funding`)
    sh.innerHTML = `<div class="grab"><span></span></div>
      <div class="shh">${mono(c.base)}<div class="nm grow"><b>${esc(c.base)} perpetual</b><span class="mut">${source === 'hl' ? 'Hyperliquid · hourly funding' : esc(c.sym) + ' · Binance USDⓈ-M'}</span></div>
      <button class="ib" data-act="close" aria-label="Close">${svgI(I.x, 18)}</button></div>
      <div class="shb">${body}</div>`
  }
  function outHtml(c) {
    const mult = side === 'long' ? 1 : -1
    const per = c.rate * size * mult // positive = you pay
    const day = per * (24 / c.h), yr = day * 365
    const cell = (l, v) => `<div><small class="mut">${l}</small><b class="${v > 0 ? 'hot' : v < 0 ? 'cool' : 'flat'}">${v > 0 ? '−' : v < 0 ? '+' : ''}${usd(v)}</b></div>`
    return cell('Next ' + c.h + 'h', per) + cell('Per day', day) + cell('Per year', yr)
  }
  function calcHtml(c) {
    const pays = c.rate * (side === 'long' ? 1 : -1) > 0
    return `<h3>Carry on a position</h3>
      <div class="crow"><div class="sides" role="tablist">${['long', 'short'].map((s) => `<button role="tab" data-side="${s}" class="${s === side ? 'on' : ''}" aria-selected="${s === side}">${s === 'long' ? 'Long' : 'Short'}</button>`).join('')}</div>
        <label class="amt"><span class="mut">$</span><input data-size inputmode="decimal" enterkeyhint="done" autocomplete="off" aria-label="Position size in US dollars" value="${N0.format(size)}"></label></div>
      <div class="out" data-out>${outHtml(c)}</div>
      <p class="mut" data-cnote>${c.rate === 0 ? 'No funding changes hands at the current rate.' : `A ${side} ${pays ? 'pays' : 'earns'} this at the live rate, before fees. The rate changes each settlement.`}</p>`
  }
  function histChart(pts, h) {
    if (!pts.length) {
      if (h.s === 'err') return `<div class="ph mut"><div>Couldn't load the history.<br>${esc(h.msg || '')}<br><button class="link" data-act="rehist">Retry</button></div></div>`
      if (h.s === 'ok') return `<div class="ph mut">No settlements yet for this market.</div>`
      return `<div class="sk" style="height:150px;border-radius:16px;margin:0"></div>`
    }
    const W = chartW(), H = 150, padT = 10, padB = 10
    const vals = pts.map((p) => p.r * 3 * 365 * 100)
    const hi = Math.max(0, ...vals), lo = Math.min(0, ...vals)
    const span = Math.max(15, hi - lo)
    const top = Math.max(hi, span * 0.12) * 1.06, bot = Math.min(lo, -span * 0.12) * 1.06
    const y = (v) => padT + ((top - v) / (top - bot)) * (H - padT - padB)
    const bw = W / pts.length
    let bars = ''
    vals.forEach((v, i) => {
      const y0 = y(0), y1 = y(v)
      bars += `<rect x="${(i * bw + bw * 0.14).toFixed(2)}" y="${Math.min(y0, y1).toFixed(1)}" width="${Math.max(0.8, bw * 0.72).toFixed(2)}" height="${Math.max(1, Math.abs(y1 - y0)).toFixed(1)}" rx="${Math.min(1.5, bw * 0.3).toFixed(1)}" fill="${v >= 0 ? 'var(--hot)' : 'var(--cool)'}"/>`
    })
    const ref = 10.95 // Binance's baseline: 0.01% per 8h
    const refLine = ref < top ? `<line x1="0" x2="${W}" y1="${y(ref).toFixed(1)}" y2="${y(ref).toFixed(1)}" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="3 4"/><text x="${W - 2}" y="${(y(ref) - 4).toFixed(1)}" text-anchor="end" font-size="10" font-weight="700" fill="currentColor" fill-opacity=".6" stroke="var(--sheet)" stroke-width="3" paint-order="stroke">baseline 11%</text>` : ''
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Funding history chart">
      <line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="currentColor" stroke-opacity=".25"/>${bars}${refLine}
      ${y(0) - y(hi) > 14 && Math.abs(y(hi) - y(ref)) > 12 ? `<text x="2" y="${(y(hi) + 3).toFixed(1)}" font-size="10" font-weight="700" fill="currentColor" fill-opacity=".6" stroke="var(--sheet)" stroke-width="3" paint-order="stroke">high ${apr(hi)}</text>` : ''}
      ${y(lo) - y(0) > 14 ? `<text x="2" y="${(y(lo) + 3).toFixed(1)}" font-size="10" font-weight="700" fill="currentColor" fill-opacity=".6" stroke="var(--sheet)" stroke-width="3" paint-order="stroke">low ${apr(lo)}</text>` : ''}
      <rect data-cur x="0" y="0" width="${Math.max(1.5, bw).toFixed(2)}" height="${H}" fill="currentColor" fill-opacity="0"/></svg>`
  }
  // The chart is drawn at its on-screen width so its labels are never stretched.
  const chartW = () => Math.max(240, Math.round((app.clientWidth || 390) - 28))
  function scrubAt(clientX) {
    const host = app.querySelector('[data-chart]'), c = all.get(sheet?.base)
    const pts = hist.get(sheet?.base)?.pts || []
    if (!host || !c || !pts.length) return
    const r = host.getBoundingClientRect()
    const i = Math.max(0, Math.min(pts.length - 1, Math.floor(((clientX - r.left) / r.width) * pts.length)))
    const p = pts[i], v = p.r * 3 * 365 * 100
    const cur = host.querySelector('[data-cur]')
    const vw = +(host.querySelector('svg')?.viewBox?.baseVal?.width) || r.width
    if (cur) { cur.setAttribute('x', ((i * vw) / pts.length).toFixed(2)); cur.setAttribute('fill-opacity', '.14') }
    const ro = app.querySelector('[data-readout]')
    if (ro) ro.innerHTML = `<span>${DT.format(p.t)}</span><b class="${dir(v)}">${rpct(p.r * 100)} · ${apr(v)} APR</b>`
  }
  function pickHtml() {
    const q = query.trim().toUpperCase()
    const list = [...all.values()].filter((c) => !q || c.base.includes(q)).sort((a, b) => (b.vol || 0) - (a.vol || 0)).slice(0, 60)
    const mine = q ? [] : board.map((b) => all.get(b)).filter(Boolean)
    const pick = (c) => {
      const on = board.includes(c.base)
      return `<div class="pick">${mono(c.base)}<div class="nm"><b>${esc(c.base)}${c.h !== (source === 'hl' ? 1 : 8) ? `<span class="iv">${c.h}h</span>` : ''}</b><span class="mut">${c.vol > 0 ? USDC.format(c.vol) + ' vol' : price(c.mark)}</span></div>
        <span class="rt"><b class="${dir(aprOf(c))}">${apr(aprOf(c))}</b><small class="mut">APR</small></span>
        <button class="tg${on ? ' on' : ''}" data-tg="${esc(c.base)}" aria-pressed="${on}" aria-label="${on ? 'Remove' : 'Add'} ${esc(c.base)}">${svgI(on ? I.check : I.plus, 19, 2.4)}</button></div>`
    }
    const rest = list.filter((c) => q || !board.includes(c.base))
    return `${mine.length ? `<div class="ctl" style="margin-top:2px"><h2>On your board · ${mine.length}</h2><button class="link" data-act="reset">Reset to majors</button></div>${mine.map(pick).join('')}<div style="height:14px"></div>` : ''}
      <div class="ctl"><h2>${q ? `Matches for “${esc(query.trim())}”` : 'Most traded perps'}</h2></div>
      ${rest.length ? rest.map(pick).join('') : `<p class="mut" style="font-size:14px;padding:8px 0">No perpetual matches “${esc(query.trim())}”.</p>`}<div style="height:8px"></div>`
  }
  function renderEditSheet() {
    const sh = app.querySelector('.sheet')
    sh.className = 'sheet tall'
    sh.setAttribute('aria-label', 'Edit coins')
    sh.innerHTML = `<div class="grab"><span></span></div>
      <div class="shh"><div class="nm grow"><b>Edit coins</b><span class="mut">${all.size} perpetuals on ${source === 'hl' ? 'Hyperliquid' : 'Binance'}</span></div>
      <button class="ib" data-act="close" aria-label="Done">${svgI(I.check, 19)}</button></div>
      <div class="shb"><label class="srch">${svgI(I.search, 18)}<input data-q type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="characters" placeholder="Search a coin, e.g. PEPE" value="${esc(query)}"></label><div data-picks>${pickHtml()}</div></div>`
  }
  function refreshEdit(popBase) {
    if (sheet?.kind !== 'edit') return
    const p = app.querySelector('[data-picks]')
    if (!p) return
    p.innerHTML = pickHtml()
    if (popBase) p.querySelectorAll(`[data-tg="${CSS.escape(popBase)}"]`).forEach((b) => b.classList.add('pop'))
  }
  function openSheet(s) {
    if (phase !== 'ready') return
    sheet = s
    if (s.kind === 'coin') { renderCoinSheet(false); loadHist(s.base) } else { query = ''; renderEditSheet() }
    const layer = app.querySelector('.layer')
    clearTimeout(closeT)
    layer.classList.add('vis'); layer.setAttribute('aria-hidden', 'false')
    void layer.offsetHeight // flush the closed position so the slide-up transition runs
    layer.classList.add('open')
  }
  let closeT = 0
  function closeSheet() {
    const layer = app.querySelector('.layer')
    if (!layer || !sheet) return
    const wasEdit = sheet.kind === 'edit'
    sheet = null
    document.activeElement?.blur?.()
    layer.classList.remove('open'); layer.setAttribute('aria-hidden', 'true')
    layer.querySelector('.sheet').style.transform = ''
    clearTimeout(closeT)
    closeT = setTimeout(() => { if (!sheet) layer.classList.remove('vis') }, ctx.paused || reduced ? 0 : 340)
    if (wasEdit) { const e = app.querySelector('[data-edges]'); if (e) e.innerHTML = edgesHtml() }
  }
  // swipe down to dismiss (grab bar + header); chart scrub
  let drag = null, scrub = null
  app.addEventListener('pointerdown', (e) => {
    const ch = e.target.closest('[data-chart]')
    if (ch && (hist.get(sheet?.base)?.pts || []).length) { scrub = e.pointerId; try { ch.setPointerCapture(e.pointerId) } catch {} scrubAt(e.clientX); return }
    const h = e.target.closest('.grab, .shh')
    if (!h || e.target.closest('button')) return
    const sh = app.querySelector('.sheet')
    drag = { y: e.clientY, dy: 0, sh, id: e.pointerId, t: performance.now() }
    sh.classList.add('drag')
  })
  app.addEventListener('pointermove', (e) => {
    if (scrub === e.pointerId) { scrubAt(e.clientX); return }
    if (!drag || e.pointerId !== drag.id) return
    drag.dy = Math.max(0, e.clientY - drag.y)
    drag.sh.style.transform = `translateY(${drag.dy}px)`
  })
  const endDrag = (e) => {
    if (scrub === e.pointerId) { scrub = null; return }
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
  const onKey = (e) => { if (e.key === 'Escape' && sheet) closeSheet() }
  document.addEventListener('keydown', onKey)

  // ── Toast ─────────────────────────────────────────────────────────────────
  let toastAct = null
  function toast(msg, act, fn) {
    const t = app.querySelector('.toast')
    if (!t) return
    toastAct = fn || null
    t.innerHTML = `<span>${esc(msg)}</span>${act ? `<button data-act="toast">${esc(act)}</button>` : ''}`
    t.classList.add('show')
    clearTimeout(toastT)
    toastT = setTimeout(hideToast, act ? 4500 : 2200)
  }
  function hideToast() { clearTimeout(toastT); toastT = 0; app.querySelector('.toast')?.classList.remove('show') }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    const t = e.target.closest('button, [data-act]')
    if (!t || t.disabled) return
    const act = t.dataset.act
    if (t.dataset.open) { openSheet({ kind: 'coin', base: t.dataset.open }); return }
    if (t.dataset.tg) { const b = t.dataset.tg; board.includes(b) ? removeCoin(b, false) : addCoin(b); return }
    if (t.dataset.unit) {
      if (t.dataset.unit === unit) return
      unit = t.dataset.unit; ctx.setState({ unit })
      app.querySelectorAll('.units button').forEach((b) => { const on = b.dataset.unit === unit; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)) })
      refreshList(); return
    }
    if (t.dataset.sort) {
      if (t.dataset.sort === sort) return
      sort = t.dataset.sort; ctx.setState({ sort })
      app.querySelectorAll('.seg button').forEach((b) => { const on = b.dataset.sort === sort; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)) })
      const l = app.querySelector('[data-list]'); if (l) l.innerHTML = listHtml(true)
      return
    }
    if (t.dataset.side) {
      if (t.dataset.side === side) return
      side = t.dataset.side; ctx.setState({ side })
      const c = all.get(sheet?.base), calc = app.querySelector('[data-calc]')
      if (c && calc) calc.innerHTML = calcHtml(c)
      return
    }
    if (act === 'refresh') { for (const h of hist.values()) h.at = 0; load(true) }
    else if (act === 'retry') { phase = 'loading'; firstPaint = true; paint(); load(true) }
    else if (act === 'close') closeSheet()
    else if (act === 'edit') openSheet({ kind: 'edit' })
    else if (act === 'add') { const b = t.dataset.base; addCoin(b).then(() => { if (alive && board.includes(b)) { if (sheet?.base === b) renderCoinSheet(true); toast(`${b} added to your board`) } }) }
    else if (act === 'remove') { const b = t.dataset.base; closeSheet(); removeCoin(b) }
    else if (act === 'reset') resetBoard()
    else if (act === 'rehist' && sheet?.base) loadHist(sheet.base, true)
    else if (act === 'toast') { const f = toastAct; hideToast(); f?.() }
    else if (act === 'restore') { loadStore().then(() => { if (alive) { paint(); loadHists(false) } }) }
  })
  app.addEventListener('input', (e) => {
    if (e.target.matches('[data-q]')) { query = e.target.value.slice(0, 20); const p = app.querySelector('[data-picks]'); if (p) p.innerHTML = pickHtml(); return }
    if (e.target.matches('[data-size]')) {
      const v = parseFloat(e.target.value.replace(/[^\d.]/g, ''))
      size = Number.isFinite(v) && v > 0 ? Math.min(v, 1e10) : 0
      const c = all.get(sheet?.base), o = app.querySelector('[data-out]')
      if (c && o) o.innerHTML = outHtml(c)
    }
  })
  app.addEventListener('change', (e) => {
    if (e.target.matches('[data-size]')) { if (size > 0) { ctx.setState({ size }); e.target.value = N0.format(size) } }
  })
  app.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); e.target.blur() } })
  app.addEventListener('animationend', (e) => { if (e.target.classList?.contains('flash')) e.target.classList.remove('flash'); if (e.target.classList?.contains('pop')) e.target.classList.remove('pop') })

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange?.(() => { applyTheme() })
  const offPause = ctx.onPause?.(() => { stopTimers(); flushTweens(); hideToast(); app.classList.add('idle') })
  const offResume = ctx.onResume?.(() => {
    app.classList.remove('idle')
    startTimers()
    if (phase === 'ready' && Date.now() - loadedAt > POLL_MS) load(false)
    else tick()
  })
  ctx.onCleanup?.(() => {
    alive = false
    stopTimers(); flushTweens(); clearTimeout(toastT); clearTimeout(closeT)
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  await loadStore()
  if (!alive) return
  await load(false)
  if (alive) loadFng()
  if (alive && !ctx.paused) startTimers()
}
