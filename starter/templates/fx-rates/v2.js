// nexow:mobile-ready
// Currency Converter — converts on the European Central Bank reference rates (via Frankfurter,
// keyless, read through ctx.data.http), with pinned favourites and a 1M / 3M / 1Y sparkline.
// All rates are fetched once against EUR and crossed locally, so swapping or changing the
// pair is instant and needs no new request.
// Storage: one ctx.store key per favourite (`fav:<CODE>` → { code, at }) and `meta` → { seeded };
// UI prefs (pair, amount, range) and the last ECB snapshot (offline fallback) in ctx.state.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'fx'
  root.innerHTML = ''

  // ── Formats & helpers ─────────────────────────────────────────────────────
  const LOC = 'en-US'
  const API = 'https://api.frankfurter.dev/v1'
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const pad = (n) => String(n).padStart(2, '0')
  const isoUTC = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  const daysAgo = (n) => isoUTC(new Date(Date.now() - n * 864e5))
  const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)) }
  const DAY_FMT = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const WDAY_FMT = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
  const YDAY_FMT = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  const fmtCache = new Map()
  const moneyFmt = (code) => {
    if (!fmtCache.has(code)) {
      let f
      try { f = new Intl.NumberFormat(LOC, { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }) } catch { f = new Intl.NumberFormat(LOC, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
      fmtCache.set(code, f)
    }
    return fmtCache.get(code)
  }
  const fracOf = (code) => { try { return moneyFmt(code).resolvedOptions().maximumFractionDigits } catch { return 2 } }
  const money = (v, code) => {
    if (!Number.isFinite(v)) return '—'
    // Tiny results (1 JPY in BHD-like terms) keep meaningful digits instead of rounding to 0.00.
    if (v !== 0 && Math.abs(v) < Math.pow(10, -fracOf(code))) return symOf(code) + new Intl.NumberFormat(LOC, { maximumSignificantDigits: 3 }).format(v)
    return moneyFmt(code).format(v)
  }
  const symOf = (code) => { try { return moneyFmt(code).formatToParts(1).find((p) => p.type === 'currency')?.value || code } catch { return code } }
  const rateFmt = (r) => {
    if (!Number.isFinite(r)) return '—'
    const a = Math.abs(r)
    const d = a >= 1000 ? 1 : a >= 100 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 5 : 7
    return new Intl.NumberFormat(LOC, { minimumFractionDigits: d, maximumFractionDigits: d }).format(r)
  }
  const pctFmt = (p) => (p > 0 ? '+' : p < 0 ? '−' : '') + new Intl.NumberFormat(LOC, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(p)) + '%'
  const dn = (() => { try { return new Intl.DisplayNames([LOC], { type: 'currency' }) } catch { return null } })()
  let names = {}
  const nameOf = (c) => { let n = ''; try { n = dn ? dn.of(c) : '' } catch {} return (n && n !== c ? n : names[c]) || c }
  const HUES = { USD: '#16a34a', EUR: '#2f5bff', GBP: '#7c3aed', JPY: '#e11d48', CHF: '#dc2626', CAD: '#ea580c', AUD: '#0891b2', CNY: '#c2410c', INR: '#f59e0b', SEK: '#0284c7', NOK: '#b91c1c', DKK: '#be123c', MXN: '#059669', BRL: '#65a30d', KRW: '#4f46e5', SGD: '#db2777', HKD: '#9333ea', NZD: '#0f766e', PLN: '#e11d48', TRY: '#dc2626', ZAR: '#ca8a04' }
  const hueOf = (c) => {
    if (HUES[c]) return HUES[c]
    let h = 0; for (const ch of c) h = (h * 31 + ch.charCodeAt(0)) % 360
    return `hsl(${h} 62% 46%)`
  }
  const badge = (c, size = 40) => {
    const s = symOf(c); const t = s.length > 2 ? c.slice(0, 3) : s
    const fs = Math.round(size * (t.length >= 3 ? 0.3 : t.length === 2 ? 0.38 : 0.46))
    return `<span class="bdg" style="--c:${hueOf(c)};width:${size}px;height:${size}px;flex:0 0 ${size}px;font-size:${fs}px">${esc(t)}</span>`
  }
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    swap: '<path d="M7 4v16M7 4L3.5 7.5M7 4l3.5 3.5M17 20V4M17 20l-3.5-3.5M17 20l3.5-3.5"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M6 12h12"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.7l5.9-.9z"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    back: '<path d="M20 7H9.5L4 12l5.5 5H20zM16.5 9.5l-5 5M11.5 9.5l5 5"/>',
    cloud: '<path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.4 4.4 0 0 0 7 18z"/><path d="M4 4l16 16"/>'
  }
  const RANGES = { '1M': 31, '3M': 92, '1Y': 366 }
  const MAX_FAVS = 10
  const POPULAR = ['GBP', 'JPY', 'CHF', 'CAD', 'AUD']

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  const okCode = (c) => typeof c === 'string' && /^[A-Z]{3}$/.test(c)
  let from = okCode(st.from) ? st.from : 'USD'
  let to = okCode(st.to) ? st.to : 'EUR'
  if (from === to) to = from === 'EUR' ? 'USD' : 'EUR'
  let amountStr = typeof st.amount === 'string' && /^\d{1,12}(\.\d{0,4})?$/.test(st.amount) ? st.amount : '100'
  let range = RANGES[st.range] ? st.range : '1M'
  let latest = null // { date, R: { CODE: per-EUR rate, EUR: 1 } }
  let stale = false // true when showing the cached snapshot because the fetch failed
  let fromCache = false // the snapshot on screen came from ctx.state and is being refreshed
  let latestErr = ''
  const series = {} // range -> { syms:Set, dates:[], R:{ CODE:[...] } }
  const seriesState = {} // range -> 'loading' | 'error' | 'ok'
  const seriesErr = {}
  let favs = [] // { code, at }
  let editing = false
  let alive = true
  let lastFetch = 0
  let swapTurns = 0
  if (st.cache && st.cache.date && st.cache.R) { latest = { date: st.cache.date, R: { ...st.cache.R, EUR: 1 } }; fromCache = true }
  const amount = () => { const n = Number(amountStr); return Number.isFinite(n) ? n : 0 }
  const savePrefs = () => { try { ctx.setState({ from, to, amount: amountStr, range, touched: !!st.touched }) } catch {} }
  const cross = (R, a, b) => (R && R[a] && R[b] ? R[b] / R[a] : NaN)
  const rate = (a = from, b = to) => cross(latest?.R, a, b)
  const codes = () => (latest ? Object.keys(latest.R).sort() : [])

  // ── Timers + the one rAF loop (tweens only; idle when nothing moves) ─────
  const timers = new Map()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.set(t, fn); return t }
  function flushTimers() { const fns = [...timers.values()]; for (const t of timers.keys()) clearTimeout(t); timers.clear(); fns.forEach((f) => { try { f() } catch {} }) }
  const tweens = new Map()
  let raf = 0
  function loop(now) {
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    raf = tweens.size && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  function tween(key, fromV, toV, apply, dur = 600) {
    if (reduced || ctx.paused || !Number.isFinite(fromV) || fromV === toV) { tweens.delete(key); apply(toV); return }
    tweens.set(key, { from: fromV, to: toV, apply, dur, start: 0 })
    if (!raf) raf = requestAnimationFrame(loop)
  }
  function flushTweens() { for (const t of tweens.values()) t.apply(t.to); tweens.clear(); if (raf) cancelAnimationFrame(raf); raf = 0 }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.fx{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.fx>#fx-app{overflow:hidden!important;overflow:clip!important;min-height:0}
#root.fx *{max-width:none!important;overflow-wrap:normal}
#root.fx svg{max-height:none!important}
#root.fx button{min-width:0;min-height:0;overflow-wrap:normal;font-size:inherit}
#fx-app{--acc:#2f5bff;--acc2:#5b7cff;--ink:#0b1440;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#fx-app.light{--page:color-mix(in srgb,var(--tbg) 92%,#c9d4ff);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(18,32,110,.06),0 10px 28px -10px rgba(18,32,110,.22);--accTx:#2448e6;--soft:color-mix(in srgb,var(--tx) 5%,transparent);--slab:linear-gradient(150deg,#3b63ff 0%,#2442d9 60%,#1d2fb0 100%)}
#fx-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 90%,#9fb0ff);--line:rgba(255,255,255,.08);--shadow:none;--accTx:#93a8ff;--soft:rgba(255,255,255,.07);--slab:linear-gradient(150deg,#3355f0 0%,#2238c4 60%,#192a96 100%)}
#fx-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#fx-app button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#fx-app button:active{transform:scale(.96)}
#root.fx #fx-app .ib{width:44px;height:44px;min-height:44px;border-radius:14px;display:grid;place-items:center;font-size:15px;color:var(--tx)}
#fx-app .ib:active{background:var(--soft)}
#fx-app .top{display:flex;align-items:center;gap:10px;padding:12px 12px 4px 18px;flex:0 0 auto}
#fx-app .top .t{flex:1;min-width:0}
#fx-app h1{margin:0;font-size:26px;font-weight:800;letter-spacing:-.03em;line-height:1.1}
#fx-app .src{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:600;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fx-app .live{width:7px;height:7px;border-radius:50%;background:var(--up);flex:0 0 7px;box-shadow:0 0 0 3px color-mix(in srgb,var(--up) 22%,transparent)}
#fx-app .live.off{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.22)}
#fx-app .live.wait{background:color-mix(in srgb,var(--tx) 30%,transparent);box-shadow:none}
#fx-app .spin svg{animation:fx-spin .9s linear infinite}
#fx-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:8px 16px max(24px,env(safe-area-inset-bottom))}
#fx-app .card{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);margin-bottom:14px}
/* ticket */
#fx-app .ticket{position:relative;border-radius:24px;box-shadow:var(--shadow);margin-bottom:14px}
#fx-app .half{position:relative;padding:14px 16px 16px}
#fx-app .half.a{background:var(--card);border:1px solid var(--line);border-bottom:0;border-radius:24px 24px 0 0;
  -webkit-mask:radial-gradient(circle 12px at 0 100%,#0000 98%,#000) left/51% 100% no-repeat,radial-gradient(circle 12px at 100% 100%,#0000 98%,#000) right/51% 100% no-repeat;
  mask:radial-gradient(circle 12px at 0 100%,#0000 98%,#000) left/51% 100% no-repeat,radial-gradient(circle 12px at 100% 100%,#0000 98%,#000) right/51% 100% no-repeat}
#fx-app .half.b{background:var(--slab);color:#fff;border-radius:0 0 24px 24px;padding-top:18px;overflow:hidden;
  -webkit-mask:radial-gradient(circle 12px at 0 0,#0000 98%,#000) left/51% 100% no-repeat,radial-gradient(circle 12px at 100% 0,#0000 98%,#000) right/51% 100% no-repeat;
  mask:radial-gradient(circle 12px at 0 0,#0000 98%,#000) left/51% 100% no-repeat,radial-gradient(circle 12px at 100% 0,#0000 98%,#000) right/51% 100% no-repeat}
#fx-app .half.b::before{content:"";position:absolute;right:-60px;top:-70px;width:220px;height:220px;border-radius:50%;background:radial-gradient(circle,rgba(160,190,255,.45),transparent 68%);pointer-events:none}
#fx-app .half.b::after{content:"";position:absolute;left:14px;right:14px;top:0;border-top:2px dashed rgba(255,255,255,.28)}
#fx-app .lbl{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
#fx-app .half.b .lbl{color:rgba(255,255,255,.7)}
#fx-app .hrow{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
#root.fx #fx-app .cur{display:inline-flex;align-items:center;gap:10px;min-height:48px;padding:4px 10px 4px 4px;margin-left:-4px;border-radius:16px;text-align:left;font-size:16px;min-width:0;max-width:100%!important}
#fx-app .cur:active{background:var(--soft)}
#fx-app .half.b .cur:active{background:rgba(255,255,255,.12)}
#fx-app .cur .cd{font-size:19px;font-weight:800;letter-spacing:-.01em;display:flex;align-items:center;gap:4px}
#fx-app .cur .nm{display:block;font-size:13px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:190px!important}
#fx-app .half.a .cur .nm{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#fx-app .half.b .cur .nm{color:rgba(255,255,255,.72)}
#fx-app .cur .cv{opacity:.55;display:inline-flex}
#fx-app .bdg{display:inline-grid;place-items:center;border-radius:50%;color:#fff;font-weight:800;letter-spacing:-.02em;background:radial-gradient(circle at 30% 25%,color-mix(in srgb,var(--c) 70%,#fff),var(--c) 70%);box-shadow:inset 0 -2px 0 rgba(0,0,0,.12),0 2px 6px -2px color-mix(in srgb,var(--c) 70%,transparent);line-height:1}
#fx-app .half.b .bdg{box-shadow:0 0 0 2px rgba(255,255,255,.85)}
#root.fx #fx-app .amt{display:block;width:100%;text-align:left;font-weight:800;letter-spacing:-.035em;line-height:1.08;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:2px 0;min-height:52px;font-size:42px;border-radius:12px}
#fx-app .amt .hint{display:inline-block;vertical-align:middle;margin-left:10px;font-size:12px;font-weight:700;letter-spacing:.02em;padding:4px 9px;border-radius:999px;background:color-mix(in srgb,var(--acc) 12%,transparent);color:var(--accTx);transform:translateY(-4px)}
#fx-app .half.b .amt{position:relative}
#fx-app .rt{position:relative;display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:6px;font-size:13px;font-weight:600;color:rgba(255,255,255,.8)}
#fx-app .rt b{color:#fff;font-weight:750}
#fx-app .slide{transition:transform .22s cubic-bezier(.2,.9,.25,1),opacity .18s}
#fx-app .ticket.sw .half.a .slide{transform:translateY(14px);opacity:0}
#fx-app .ticket.sw .half.b .slide{transform:translateY(-14px);opacity:0}
#root.fx #fx-app .swap{position:absolute;right:22px;top:var(--sy,50%);transform:translateY(-50%);z-index:3;width:52px;height:52px;min-height:52px;border-radius:50%;display:grid;place-items:center;
  background:var(--card);color:var(--accTx);box-shadow:0 6px 18px -4px rgba(20,40,160,.45),0 0 0 4px var(--page)}
#fx-app .swap:active{transform:translateY(-50%) scale(.92)}
#fx-app .swap svg{transition:transform .42s cubic-bezier(.3,1.4,.5,1)}
#fx-app .sk{display:inline-block;border-radius:10px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--tx) 11%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:fx-sh 1.3s linear infinite;vertical-align:middle}
#fx-app .half.b .sk{background:linear-gradient(90deg,rgba(255,255,255,.14),rgba(255,255,255,.3),rgba(255,255,255,.14));background-size:200% 100%}
/* banner */
#fx-app .banner{display:flex;align-items:center;gap:10px;padding:10px 8px 10px 14px;border-radius:16px;margin-bottom:12px;background:rgba(245,158,11,.14);color:color-mix(in srgb,#b45309 70%,var(--tx));font-size:13.5px;font-weight:600}
#fx-app.dark .banner{color:#fcd34d}
#fx-app .banner span{flex:1;min-width:0}
#root.fx #fx-app .banner button{min-height:36px;padding:0 12px;border-radius:11px;font-size:13.5px;font-weight:750;background:rgba(245,158,11,.2);white-space:nowrap}
/* chart */
#fx-app .chart{padding:16px 16px 12px}
#fx-app .ch-h{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
#fx-app .pair{font-size:13px;font-weight:700;letter-spacing:.02em;display:flex;align-items:center;gap:6px;white-space:nowrap}
#fx-app .big{font-size:30px;font-weight:800;letter-spacing:-.03em;line-height:1.1;margin-top:2px;white-space:nowrap}
#fx-app .chg{display:inline-flex;align-items:center;gap:4px;font-size:13px;font-weight:750;padding:3px 8px;border-radius:999px;margin-top:6px;white-space:nowrap}
#fx-app .chg.up{color:var(--up);background:color-mix(in srgb,var(--up) 13%,transparent)}
#fx-app .chg.down{color:var(--down);background:color-mix(in srgb,var(--down) 13%,transparent)}
#fx-app .chg.flat{background:var(--soft)}
#fx-app .seg{display:flex;gap:2px;padding:3px;border-radius:13px;background:var(--soft);flex:0 0 auto}
#root.fx #fx-app .seg button{min-height:34px;padding:0 11px;border-radius:10px;font-size:13px;font-weight:700;white-space:nowrap;color:color-mix(in srgb,var(--tx) 60%,transparent)}
#fx-app .seg button.on{background:var(--card);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#fx-app.dark .seg button.on{background:rgba(255,255,255,.16);color:#fff;box-shadow:none}
#fx-app .plot{position:relative;height:150px;margin:10px -4px 4px;touch-action:pan-y}
#root.fx #fx-app .plot svg{display:block;width:100%;height:150px;max-width:none!important;max-height:none!important;overflow:visible}
#fx-app .plot .tip{position:absolute;top:0;transform:translateX(-50%);padding:5px 9px;border-radius:10px;background:var(--ink);color:#fff;font-size:12px;font-weight:700;white-space:nowrap;pointer-events:none;opacity:0;transition:opacity .15s}
#fx-app.dark .plot .tip{background:#e8ecff;color:#0b1440}
#fx-app .plot.scrub .tip{opacity:1}
#fx-app .plot .tip small{font-weight:600;opacity:.7;margin-right:6px}
#fx-app .plot .msg{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;font-size:13.5px;font-weight:600}
#fx-app .hl{display:flex;justify-content:space-between;gap:10px;font-size:12.5px;font-weight:600;padding-top:6px;border-top:1px solid color-mix(in srgb,var(--tx) 7%,transparent)}
#fx-app .hl b{color:var(--tx);font-weight:750}
#fx-app .lnk{color:var(--accTx);font-weight:750}
#root.fx #fx-app .btn{min-height:44px;padding:0 18px;border-radius:14px;font-size:15px;font-weight:750;background:var(--acc);color:#fff;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:8px}
#root.fx #fx-app .btn.sec{background:color-mix(in srgb,var(--acc) 12%,transparent);color:var(--accTx)}
#root.fx #fx-app .btn.sm{min-height:36px;padding:0 14px;font-size:13.5px;border-radius:12px}
/* favourites */
#fx-app .fh{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:20px 4px 8px}
#fx-app h2{margin:0;font-size:17px;font-weight:800;letter-spacing:-.015em}
#fx-app h2 small{font-size:13px;font-weight:600;margin-left:6px}
#fx-app .fh .acts{display:flex;gap:4px}
#root.fx #fx-app .tb{min-height:36px;padding:0 12px;border-radius:11px;font-size:14px;font-weight:700;color:var(--accTx);white-space:nowrap;display:inline-flex;align-items:center;gap:4px}
#fx-app .tb:active{background:var(--soft)}
#fx-app .favs{padding:4px 0;overflow:hidden}
#root.fx #fx-app .fav{display:flex;align-items:center;gap:12px;width:100%;min-height:64px;padding:10px 14px;text-align:left;font-size:15px;border-radius:0;position:relative}
#fx-app .fav+.fav::before{content:"";position:absolute;top:0;left:66px;right:14px;border-top:1px solid color-mix(in srgb,var(--tx) 7%,transparent)}
#fx-app .fav:active{transform:none;background:var(--soft)}
#fx-app .fav.on{background:color-mix(in srgb,var(--acc) 8%,transparent)}
#fx-app .fav.on .fc::after{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--acc);margin-left:6px;vertical-align:middle}
#fx-app .fav .fl{flex:1;min-width:0}
#fx-app .fav .fc{font-weight:800;font-size:16px}
#fx-app .fav .fn{font-size:12.5px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
#fx-app .fav .sp{flex:0 0 54px;width:54px;height:24px}
#root.fx #fx-app .fav .sp svg{width:54px;height:24px;display:block}
#fx-app .fav .fr{text-align:right;flex:0 0 auto;min-width:92px}
#fx-app .fav .fv{font-weight:800;font-size:16px;white-space:nowrap;letter-spacing:-.01em}
#fx-app .fav .fp{font-size:12px;font-weight:700;margin-top:2px;white-space:nowrap}
#fx-app .up{color:var(--up)} #fx-app .down{color:var(--down)}
#root.fx #fx-app .rm{width:34px;height:34px;min-height:34px;min-width:0;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--down) 14%,transparent);color:var(--down);flex:0 0 34px}
#fx-app .favs.ed .sp{display:none}
#fx-app .favs.ed .fav+.fav::before{left:14px}
#fx-app .fav.in{animation:fx-in .42s cubic-bezier(.2,.9,.25,1) both}
#fx-app .empty{padding:22px 18px;text-align:center}
#fx-app .empty .ring{width:64px;height:64px;margin:0 auto 10px;border-radius:50%;display:grid;place-items:center;color:var(--accTx);background:color-mix(in srgb,var(--acc) 12%,transparent)}
#fx-app .empty p{margin:4px 0 14px;font-size:14px}
#fx-app .empty h3{margin:0;font-size:16px;font-weight:800}
#fx-app .foot{font-size:11.5px;line-height:1.45;text-align:center;margin:18px 12px 4px}
#fx-app .err{padding:34px 22px;text-align:center}
#fx-app .err .ring{width:68px;height:68px;margin:0 auto 12px;border-radius:50%;display:grid;place-items:center;color:var(--down);background:color-mix(in srgb,var(--down) 12%,transparent)}
#fx-app .err h3{margin:0 0 6px;font-size:17px;font-weight:800}
#fx-app .err p{margin:0 0 16px;font-size:14px}
/* sheets */
#fx-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#fx-app .scrim{position:absolute;inset:0;background:rgba(6,12,40,.42);opacity:0;transition:opacity .28s}
#root.fx #fx-app .sheet{max-width:none!important;max-height:92%!important}
#fx-app .sheet{position:relative;width:100%;overflow:hidden;display:flex;flex-direction:column;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#fx-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#b8c4ff)}
#fx-app .layer.open .scrim{opacity:1}
#fx-app .layer.open .sheet{transform:translateY(0)}
#fx-app .sheet.drag{transition:none}
#fx-app .grab{display:flex;justify-content:center;padding:8px 0 2px;touch-action:none}
#fx-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#fx-app .shh{display:flex;align-items:center;justify-content:space-between;padding:0 8px 0 18px;touch-action:none}
#fx-app .shh h3{margin:0;font-size:17px;font-weight:800}
#fx-app .shb{overflow:auto;overscroll-behavior:contain;padding:4px 16px 4px;min-height:0;flex:1 1 auto}
#fx-app .kv{text-align:center;padding:6px 0 2px}
#fx-app .kv .v{font-size:46px;font-weight:800;letter-spacing:-.035em;white-space:nowrap;line-height:1.1}
#fx-app .kv .v .s{opacity:.4;margin-right:4px}
#fx-app .kv .v.pulse{animation:fx-pop .18s ease}
#fx-app .kv .o{font-size:15px;font-weight:700;color:var(--accTx);margin-top:4px;white-space:nowrap;min-height:20px}
#fx-app .qa{display:flex;gap:6px;justify-content:center;margin:12px 0 10px}
#root.fx #fx-app .qa button{min-height:38px;padding:0 6px;flex:1 1 0;min-width:0;border-radius:999px;font-size:14px;font-weight:700;background:var(--soft);white-space:nowrap}
#fx-app .kp{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#root.fx #fx-app .k{min-height:56px;border-radius:16px;font-size:24px;font-weight:650;background:var(--soft);display:grid;place-items:center}
#fx-app .k:active{background:color-mix(in srgb,var(--acc) 18%,transparent)}
#fx-app .sacts{display:flex;gap:8px;margin:12px 0 4px}
#fx-app .sacts .btn{flex:1}
#fx-app .srch{position:relative;margin:4px 0 8px}
#fx-app .srch svg{position:absolute;left:13px;top:50%;transform:translateY(-50%);opacity:.5}
#fx-app .srch input{width:100%;min-height:46px;border-radius:14px;border:1.5px solid transparent;background:var(--soft);color:var(--tx);padding:0 14px 0 40px;font:inherit;font-size:16px;outline:none;-webkit-appearance:none;appearance:none}
#fx-app .srch input:focus{border-color:color-mix(in srgb,var(--acc) 60%,transparent)}
#fx-app .grp{display:flex;justify-content:space-between;gap:8px;font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;margin:12px 4px 4px}
#fx-app .grp i{font-style:normal;text-transform:none;letter-spacing:0;font-weight:650;margin-right:52px;white-space:nowrap}
#fx-app .pr{display:flex;align-items:center;gap:6px;border-radius:14px}
#fx-app .pr.sel{background:color-mix(in srgb,var(--acc) 10%,transparent)}
#root.fx #fx-app .pr .pk{flex:1;min-width:0;display:flex;align-items:center;gap:12px;min-height:56px;padding:6px 8px;text-align:left;font-size:15px;border-radius:14px}
#fx-app .pr .pk:active{transform:none;background:var(--soft)}
#fx-app .pr .pc{font-weight:800;font-size:15.5px}
#fx-app .pr .pn{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fx-app .pr .pl{flex:1;min-width:0}
#fx-app .pr .px{font-size:13px;font-weight:650;white-space:nowrap}
#root.fx #fx-app .pr .st{width:44px;height:44px;min-height:44px;border-radius:12px;display:grid;place-items:center;color:color-mix(in srgb,var(--tx) 30%,transparent);flex:0 0 44px}
#root.fx #fx-app .pr .st.on{color:#f5b301}
#fx-app .pr .st.on svg{fill:currentColor}
#fx-app .pr .st.pop svg{animation:fx-star .4s cubic-bezier(.3,1.6,.5,1)}
#fx-app .none{text-align:center;padding:26px 0;font-size:14px}
/* toast */
#fx-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;min-height:52px;border-radius:16px;background:var(--ink);color:#fff;font-size:14.5px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transform:translateY(20px);opacity:0;transition:transform .28s cubic-bezier(.2,.9,.25,1),opacity .2s;pointer-events:none}
#fx-app.dark .toast{background:#e8ecff;color:#0b1440}
#fx-app .toast.show{transform:none;opacity:1;pointer-events:auto}
#fx-app .toast span{flex:1;min-width:0}
#root.fx #fx-app .toast button{min-height:40px;padding:0 14px;border-radius:12px;font-size:14.5px;font-weight:800;color:#9fb3ff;white-space:nowrap}
#root.fx #fx-app.dark .toast button{color:#2448e6}
#fx-app .toast button:empty{display:none}
@keyframes fx-sh{0%{background-position:200% 0}100%{background-position:-200% 0}}
@keyframes fx-spin{to{transform:rotate(360deg)}}
@keyframes fx-pop{50%{transform:scale(1.04)}}
@keyframes fx-in{from{opacity:0;transform:translateY(10px)}}
@keyframes fx-star{0%{transform:scale(.6) rotate(-30deg)}100%{transform:none}}
@media (prefers-reduced-motion:reduce){#fx-app *{animation:none!important;transition:none!important}}
`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'fx-app'
  root.appendChild(app)
  function applyTheme() {
    const t = ctx.theme || {}; const c = t.colors || {}
    const dark = t.dark != null ? !!t.dark : false
    app.className = dark ? 'dark' : 'light'
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
    app.style.setProperty('--up', c.up || (dark ? '#22c55e' : '#16a34a'))
    app.style.setProperty('--down', c.down || (dark ? '#ef4444' : '#dc2626'))
  }
  applyTheme()

  app.innerHTML = `
    <div class="top"><div class="t"><h1>Currency</h1><div class="src"><span class="live wait" data-r="dot"></span><span data-r="src">Loading ECB reference rates…</span></div></div>
      <button class="ib" data-act="refresh" aria-label="Refresh rates">${svg(I.refresh, 21)}</button></div>
    <div class="scroll" data-r="scroll"></div>
    <div class="toast" role="status" aria-live="polite"><span></span><button data-act="toast"></button></div>`
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)
  const scrollEl = $('scroll')
  const toastEl = app.querySelector('.toast')
  const refreshBtn = app.querySelector('[data-act=refresh]')

  // ── Toast ─────────────────────────────────────────────────────────────────
  let toastAction = null; let toastT = 0
  function toast(msg, label = '', action = null) {
    toastEl.querySelector('span').textContent = msg
    toastEl.querySelector('button').textContent = label
    toastAction = action
    toastEl.classList.add('show')
    if (toastT) { clearTimeout(toastT); timers.delete(toastT) }
    toastT = later(() => { toastEl.classList.remove('show'); toastAction = null }, 3600)
  }
  function hideToastNow() { toastEl.classList.remove('show'); toastAction = null }

  // ── Layout (built once, painted in parts) ─────────────────────────────────
  function buildMain() {
    scrollEl.innerHTML = `
      <div data-r="banner"></div>
      <section class="ticket" data-r="ticket">
        <div class="half a"><div class="hrow"><span class="lbl mut">You convert</span></div>
          <div class="slide"><button class="cur" data-pick="from" data-r="curA"></button>
          <button class="amt" data-act="keypad" data-r="amtA" aria-label="Edit amount"></button></div></div>
        <div class="half b"><div class="hrow"><span class="lbl">You get</span></div>
          <div class="slide"><button class="cur" data-pick="to" data-r="curB"></button>
          <div class="amt" data-r="amtB" aria-live="polite"></div>
          <div class="rt" data-r="rt"></div></div></div>
        <button class="swap" data-act="swap" aria-label="Swap currencies" data-r="swap">${svg(I.swap, 24, 2.2)}</button>
      </section>
      <section class="card chart">
        <div class="ch-h"><div style="min-width:0"><div class="pair mut" data-r="pair"></div><div class="big" data-r="big"></div><div data-r="chg"></div></div>
          <div class="seg" role="tablist">${Object.keys(RANGES).map((k) => `<button data-range="${k}" role="tab">${k}</button>`).join('')}</div></div>
        <div class="plot" data-r="plot"></div>
        <div class="hl mut" data-r="hl"></div>
      </section>
      <div class="fh"><h2 data-r="fhT">Favourites</h2><div class="acts" data-r="fhA"></div></div>
      <section class="card favs" data-r="favs"></section>
      <p class="foot mut">Reference rates published by the European Central Bank around 16:00 CET on working days, via Frankfurter. Indicative mid-market rates — your bank or card will add a margin.</p>`
  }
  buildMain()

  function paintHeader() {
    const dot = $('dot'); const src = $('src')
    if (!latest) { dot.className = 'live wait'; src.textContent = latestErr ? 'Rates unavailable' : 'Loading ECB reference rates…'; return }
    dot.className = 'live' + (stale ? ' off' : fromCache ? ' wait' : '')
    src.textContent = (stale ? 'Offline · ' : fromCache ? 'Updating · last ' : 'ECB reference · ') + WDAY_FMT.format(parseISO(latest.date))
  }
  function curBtn(c) { return `${badge(c, 40)}<span style="min-width:0"><span class="cd">${esc(c)}<span class="cv">${svg(I.chev, 16, 2.6)}</span></span><span class="nm">${esc(nameOf(c))}</span></span>` }
  const amtSize = (s) => (s.length <= 9 ? 42 : s.length <= 12 ? 34 : s.length <= 15 ? 28 : 23)
  let shownOut = NaN
  function paintTicket(animate = true) {
    $('curA').innerHTML = curBtn(from)
    $('curB').innerHTML = curBtn(to)
    const a = $('amtA'); const txt = money(amount(), from)
    a.style.fontSize = amtSize(txt) + 'px'
    a.innerHTML = esc(txt) + (amount() === 100 && !st.touched ? '<span class="hint">Tap to edit</span>' : '')
    const b = $('amtB'); const rt = $('rt')
    const r = rate()
    if (!latest) {
      b.innerHTML = '<span class="sk" style="width:62%;height:40px"></span>'
      rt.innerHTML = '<span class="sk" style="width:58%;height:14px"></span>'
      return
    }
    const target = amount() * r
    const setOut = (v) => { shownOut = v; const t = money(v, to); b.style.fontSize = amtSize(money(target, to)) + 'px'; b.textContent = t }
    if (animate && Number.isFinite(shownOut) && Number.isFinite(target)) tween('out', shownOut, target, setOut, 520); else { tweens.delete('out'); setOut(target) }
    rt.innerHTML = `<span>1 ${esc(from)} = <b>${esc(rateFmt(r))}</b> ${esc(to)}</span><span>1 ${esc(to)} = <b>${esc(rateFmt(1 / r))}</b> ${esc(from)}</span>`
  }
  function placeSwap() {
    const tk = $('ticket'); const b = tk?.querySelector('.half.b')
    if (b) tk.style.setProperty('--sy', b.offsetTop + 'px')
  }
  function paintBanner() {
    const el = $('banner')
    el.innerHTML = stale && latest ? `<div class="banner">${svg(I.cloud, 18)}<span>Couldn't refresh — showing rates from ${esc(DAY_FMT.format(parseISO(latest.date)))}.</span><button data-act="retry">Retry</button></div>` : ''
  }

  // ── Chart ─────────────────────────────────────────────────────────────────
  let chartPts = [] // [{ d, v }]
  let plotW = 320
  const PH = 150; const PT = 30; const PB = 8
  function pairSeries(rg, a = from, b = to) {
    const s = series[rg]
    if (!s || !s.syms.has(a) || !s.syms.has(b)) return null
    const pts = []
    for (let i = 0; i < s.dates.length; i++) {
      const v = cross(s.rows[i], a, b)
      if (Number.isFinite(v)) pts.push({ d: s.dates[i], v })
    }
    if (latest && !stale && pts.length && latest.date > pts[pts.length - 1].d) { const v = rate(a, b); if (Number.isFinite(v)) pts.push({ d: latest.date, v }) }
    return pts
  }
  function paintChart() {
    app.querySelectorAll('[data-range]').forEach((b) => { b.classList.toggle('on', b.dataset.range === range); b.setAttribute('aria-selected', b.dataset.range === range) })
    $('pair').innerHTML = `${esc(from)} <span style="opacity:.6">→</span> ${esc(to)}`
    const r = rate()
    const big = $('big')
    big.textContent = latest ? rateFmt(r) : ''
    if (!latest) big.innerHTML = '<span class="sk" style="width:130px;height:30px"></span>'
    const plot = $('plot'); const chg = $('chg'); const hl = $('hl')
    const stt = seriesState[range]
    const pts = pairSeries(range)
    if (!pts || pts.length < 2) {
      chartPts = []
      chg.innerHTML = ''
      hl.innerHTML = '&nbsp;'
      if (stt === 'error') plot.innerHTML = `<div class="msg mut"><span>Couldn't load the ${esc(range)} history${seriesErr[range] ? ` (${esc(seriesErr[range])})` : ''}.</span><button class="btn sec sm" data-act="retry-series">Retry</button></div>`
      else if (stt === 'ok' && pts) plot.innerHTML = `<div class="msg mut">No history for this pair yet.</div>`
      else plot.innerHTML = `<div class="sk" style="position:absolute;left:4px;right:4px;top:28px;bottom:8px;border-radius:14px"></div>`
      return
    }
    chartPts = pts
    const first = pts[0].v; const last = pts[pts.length - 1].v
    const p = (last / first - 1) * 100
    const cls = Math.abs(p) < 0.005 ? 'flat' : p > 0 ? 'up' : 'down'
    chg.innerHTML = `<span class="chg ${cls}">${cls === 'up' ? '▲' : cls === 'down' ? '▼' : ''} ${esc(pctFmt(p))} <span style="font-weight:600;opacity:.75">· ${esc({ '1M': '30 days', '3M': '3 months', '1Y': '1 year' }[range])}</span></span>`
    const gn = Math.min(48, pts.length)
    ctx.glance?.set({ template: 'sparkline', title: `${from} → ${to} · ${range}`, value: rateFmt(last), unit: to, points: Array.from({ length: gn }, (_, i) => pts[Math.round((i * (pts.length - 1)) / (gn - 1))].v), delta: { text: pctFmt(p), trend: cls }, accent: 'teal', staleAfter: 3 * 86400 }).catch(() => {})
    let lo = Infinity; let hi = -Infinity; let loI = 0; let hiI = 0
    pts.forEach((q, i) => { if (q.v < lo) { lo = q.v; loI = i } if (q.v > hi) { hi = q.v; hiI = i } })
    hl.innerHTML = `<span>Low <b>${esc(rateFmt(lo))}</b> · ${esc(DAY_FMT.format(parseISO(pts[loI].d)))}</span><span>High <b>${esc(rateFmt(hi))}</b> · ${esc(DAY_FMT.format(parseISO(pts[hiI].d)))}</span>`
    plotW = Math.max(200, plot.clientWidth || 320)
    const span = hi - lo || hi * 0.001 || 1
    const X = (i) => 6 + (i / (pts.length - 1)) * (plotW - 12)
    const Y = (v) => PT + (1 - (v - lo) / span) * (PH - PT - PB)
    let d = ''
    pts.forEach((q, i) => { d += (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(q.v).toFixed(1) })
    const area = d + `L${X(pts.length - 1).toFixed(1)},${PH}L${X(0).toFixed(1)},${PH}Z`
    const col = cls === 'down' ? 'var(--down)' : 'var(--accTx)'
    const base = Y(first)
    plot.innerHTML = `<svg viewBox="0 0 ${plotW} ${PH}" preserveAspectRatio="none" aria-label="${esc(from)} to ${esc(to)}, ${esc(range)} history">
      <defs><linearGradient id="fx-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".28"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
      <line x1="0" x2="${plotW}" y1="${base.toFixed(1)}" y2="${base.toFixed(1)}" stroke="currentColor" stroke-opacity=".18" stroke-dasharray="3 4"/>
      <path d="${area}" fill="url(#fx-g)"/>
      <path class="ln" d="${d}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
      <circle cx="${X(pts.length - 1).toFixed(1)}" cy="${Y(last).toFixed(1)}" r="8" fill="${col}" opacity=".18"/>
      <circle cx="${X(pts.length - 1).toFixed(1)}" cy="${Y(last).toFixed(1)}" r="4" fill="${col}" stroke="var(--card)" stroke-width="2"/>
      <g data-r="cur" style="display:none"><line data-r="cx" y1="${PT - 6}" y2="${PH}" stroke="currentColor" stroke-opacity=".35"/><circle data-r="cd" r="5" fill="${col}" stroke="var(--card)" stroke-width="2.5"/></g>
    </svg><div class="tip" data-r="tip"></div>`
    // draw-on animation for the line
    const ln = plot.querySelector('.ln')
    if (!reduced && ln.getTotalLength) {
      try { const L = ln.getTotalLength(); ln.style.strokeDasharray = L; ln.style.strokeDashoffset = L; void ln.getBoundingClientRect(); ln.style.transition = 'stroke-dashoffset .7s cubic-bezier(.3,.8,.3,1)'; ln.style.strokeDashoffset = '0'; later(() => { ln.style.strokeDasharray = ''; ln.style.transition = '' }, 760) } catch {}
    }
    plot._xy = { X, Y }
  }
  function scrubAt(clientX) {
    const plot = $('plot'); if (!chartPts.length || !plot._xy) return
    const box = plot.getBoundingClientRect()
    const x = Math.max(0, Math.min(box.width, clientX - box.left)) * (plotW / box.width)
    const i = Math.max(0, Math.min(chartPts.length - 1, Math.round(((x - 6) / (plotW - 12)) * (chartPts.length - 1))))
    const q = chartPts[i]; const { X, Y } = plot._xy
    const g = plot.querySelector('[data-r=cur]'); g.style.display = ''
    const cx = plot.querySelector('[data-r=cx]'); cx.setAttribute('x1', X(i)); cx.setAttribute('x2', X(i))
    const cd = plot.querySelector('[data-r=cd]'); cd.setAttribute('cx', X(i)); cd.setAttribute('cy', Y(q.v))
    const tip = plot.querySelector('[data-r=tip]')
    tip.innerHTML = `<small>${esc((range === '1Y' ? YDAY_FMT : WDAY_FMT).format(parseISO(q.d)))}</small>${esc(rateFmt(q.v))}`
    const px = (X(i) / plotW) * box.width
    const tw = tip.offsetWidth || 120
    tip.style.left = Math.max(tw / 2, Math.min(box.width - tw / 2, px)) + 'px'
    plot.classList.add('scrub')
    $('big').textContent = rateFmt(q.v)
  }
  function endScrub() {
    const plot = $('plot'); plot.classList.remove('scrub')
    const g = plot.querySelector('[data-r=cur]'); if (g) g.style.display = 'none'
    if (latest) $('big').textContent = rateFmt(rate())
  }

  // ── Favourites ────────────────────────────────────────────────────────────
  let staggerFavs = true
  function spark(pts) {
    if (!pts || pts.length < 2) return ''
    let lo = Infinity; let hi = -Infinity
    for (const q of pts) { lo = Math.min(lo, q.v); hi = Math.max(hi, q.v) }
    const span = hi - lo || 1
    const d = pts.map((q, i) => (i ? 'L' : 'M') + (1 + (i / (pts.length - 1)) * 52).toFixed(1) + ',' + (2 + (1 - (q.v - lo) / span) * 20).toFixed(1)).join('')
    const up = pts[pts.length - 1].v >= pts[0].v
    return `<svg viewBox="0 0 54 24"><path d="${d}" fill="none" stroke="var(--${up ? 'up' : 'down'})" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/></svg>`
  }
  function paintFavs() {
    const box = $('favs'); const acts = $('fhA')
    const list = editing ? favs : favs.filter((f) => f.code !== from)
    $('fhT').innerHTML = `Favourites${list.length ? `<small class="mut">${esc(money(amount(), from))}</small>` : ''}`
    acts.innerHTML = favs.length ? `<button class="tb" data-act="edit">${editing ? 'Done' : 'Edit'}</button><button class="tb" data-act="add-fav" aria-label="Add a favourite">${svg(I.plus, 18, 2.4)}Add</button>` : ''
    if (!favs.length) {
      box.innerHTML = `<div class="empty"><div class="ring">${svg(I.star, 30, 1.8)}</div><h3>Pin the currencies you use</h3><p class="mut">See your amount in all of them at a glance, with their 30-day trend.</p>
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap"><button class="btn" data-act="popular">Add ${POPULAR.slice(0, 3).join(' · ')}</button><button class="btn sec" data-act="add-fav">Choose…</button></div></div>`
      return
    }
    if (!list.length) { box.innerHTML = `<div class="empty"><p class="mut" style="margin:0">Your only favourite is the currency you're converting from.</p></div>`; return }
    box.classList.toggle('ed', editing)
    const s1 = series['1M']
    box.innerHTML = list.map((f, i) => {
      const r = rate(from, f.code)
      const pts = s1 ? pairSeries('1M', from, f.code) : null
      const p = pts && pts.length > 1 ? (pts[pts.length - 1].v / pts[0].v - 1) * 100 : NaN
      const pc = !Number.isFinite(p) ? '' : `<div class="fp ${p > 0.005 ? 'up' : p < -0.005 ? 'down' : 'mut'}">${esc(pctFmt(p))}</div>`
      const val = latest && Number.isFinite(r) ? money(amount() * r, f.code) : '—'
      return `<button class="fav${f.code === to ? ' on' : ''}${staggerFavs && !reduced ? ' in' : ''}" data-fav="${esc(f.code)}" style="animation-delay:${i * 45}ms" aria-label="Convert to ${esc(f.code)}">
        ${editing ? `<span class="rm" data-rm="${esc(f.code)}" role="button" aria-label="Remove ${esc(f.code)}">${svg(I.minus, 18, 2.6)}</span>` : ''}
        ${badge(f.code, 40)}<span class="fl"><div class="fc">${esc(f.code)}</div><div class="fn mut">${esc(nameOf(f.code))}</div></span>
        <span class="sp">${pts ? spark(pts) : seriesState['1M'] === 'error' ? '' : '<span class="sk" style="width:54px;height:20px"></span>'}</span>
        <span class="fr"><div class="fv">${latest ? esc(val) : '<span class="sk" style="width:80px;height:18px"></span>'}</div>${pc || `<div class="fp mut">${latest && Number.isFinite(r) ? esc(rateFmt(r)) : ''}</div>`}</span></button>`
    }).join('')
    staggerFavs = false
  }

  function paintAll(animate = true) {
    paintHeader(); paintBanner(); paintTicket(animate); paintChart(); paintFavs(); placeSwap()
  }
  function paintError() {
    paintHeader()
    scrollEl.innerHTML = `<div class="card err"><div class="ring">${svg(I.cloud, 32, 1.8)}</div><h3>Couldn't load exchange rates</h3>
      <p class="mut">${esc(latestErr || 'The rate service did not answer.')}</p><button class="btn" data-act="retry">${svg(I.refresh, 18, 2.4)}Retry</button></div>
      <p class="foot mut">Rates come from the European Central Bank via Frankfurter. Check your connection and try again.</p>`
  }

  // ── Data ──────────────────────────────────────────────────────────────────
  const describe = (res) => (res.status === 429 ? 'Too many requests — try again in a minute.' : res.status >= 500 ? `The rate service is having trouble (HTTP ${res.status}).` : `Unexpected answer (HTTP ${res.status}).`)
  let loadingLatest = false
  async function loadLatest(force = false) {
    if (loadingLatest) return
    loadingLatest = true
    refreshBtn.classList.add('spin')
    try {
      const res = await ctx.data.http({ url: `${API}/latest`, cacheSeconds: force ? 30 : 900 })
      if (!alive) return
      if (res.status !== 200 || !res.data || !res.data.rates) throw new Error(describe(res))
      const R = { EUR: 1 }
      for (const [k, v] of Object.entries(res.data.rates)) if (Number.isFinite(v) && v > 0) R[k] = v
      latest = { date: res.data.date, R }
      stale = false; fromCache = false; latestErr = ''
      lastFetch = Date.now()
      try { ctx.setState({ cache: { date: latest.date, R } }) } catch {}
    } catch (e) {
      if (!alive) return
      latestErr = e?.message || 'Network error.'
      if (latest) stale = true
      fromCache = false
    } finally {
      loadingLatest = false
      refreshBtn.classList.remove('spin')
    }
  }
  async function loadNames() {
    try {
      const res = await ctx.data.http({ url: `${API}/currencies`, cacheSeconds: 86400 })
      if (alive && res.status === 200 && res.data && typeof res.data === 'object') { names = res.data; if (latest) { paintTicket(false); paintFavs() } }
    } catch { /* Intl.DisplayNames covers the names */ }
  }
  const wantSyms = (rg) => { const s = new Set([from, to]); if (rg === '1M') favs.forEach((f) => s.add(f.code)); return s }
  const seriesReq = {}
  async function loadSeries(rg, force = false) {
    const need = wantSyms(rg)
    const have = series[rg]
    if (!force && have && [...need].every((c) => have.syms.has(c))) return
    const syms = new Set(have && !force ? [...have.syms, ...need] : need)
    const list = [...syms].filter((c) => c !== 'EUR').sort()
    const token = {}
    seriesReq[rg] = token
    seriesState[rg] = 'loading'
    if (rg === range) paintChart()
    try {
      let rows = []; let dates = []
      if (list.length) {
        const res = await ctx.data.http({ url: `${API}/${daysAgo(RANGES[rg])}..?symbols=${list.join(',')}`, cacheSeconds: force ? 60 : 3600, timeoutMs: 15000 })
        if (!alive || seriesReq[rg] !== token) return
        if (res.status !== 200 || !res.data || !res.data.rates) throw new Error(res.status === 200 ? 'empty answer' : `HTTP ${res.status}`)
        dates = Object.keys(res.data.rates).sort()
        rows = dates.map((d) => ({ EUR: 1, ...res.data.rates[d] }))
      }
      syms.add('EUR')
      series[rg] = { syms, dates, rows }
      seriesState[rg] = 'ok'
    } catch (e) {
      if (!alive || seriesReq[rg] !== token) return
      seriesState[rg] = 'error'; seriesErr[rg] = e?.message || 'network error'
    }
    if (rg === range) paintChart()
    if (rg === '1M') paintFavs()
  }
  async function loadFavs() {
    try {
      const rows = await ctx.store.list()
      const meta = rows.find((r) => r.key === 'meta')
      favs = rows.filter((r) => r.key.startsWith('fav:') && r.value && okCode(r.value.code)).map((r) => ({ code: r.value.code, at: Number(r.value.at) || 0 })).sort((a, b) => a.at - b.at)
      if (!meta && !favs.length) {
        // First launch: start with a few popular currencies (real rates, removable like any favourite).
        const base = Date.now()
        favs = ['EUR', 'GBP', 'JPY', 'CHF', 'CAD'].filter((c) => c !== from).slice(0, 4).map((code, i) => ({ code, at: base + i }))
        Promise.all([ctx.store.put('meta', { seeded: true }), ...favs.map((f) => ctx.store.put('fav:' + f.code, f))]).catch(() => {})
      }
    } catch {
      favs = [{ code: 'EUR', at: 1 }, { code: 'GBP', at: 2 }, { code: 'JPY', at: 3 }].filter((c) => c.code !== from)
      later(() => toast("Couldn't load your favourites — showing defaults"), 400)
    }
  }
  async function persist(op) {
    try { await op() } catch { if (alive) toast("Couldn't save — check your connection", 'Retry', () => persist(op)) }
  }
  function addFav(code, quiet) {
    if (favs.some((f) => f.code === code)) return
    if (favs.length >= MAX_FAVS) { toast(`Up to ${MAX_FAVS} favourites — remove one first`); return false }
    const f = { code, at: Date.now() + favs.length }
    favs.push(f)
    persist(() => ctx.store.put('fav:' + code, f))
    if (!quiet) toast(`${code} pinned to favourites`)
    loadSeries('1M')
    return true
  }
  function removeFav(code) {
    const f = favs.find((x) => x.code === code); if (!f) return
    favs = favs.filter((x) => x.code !== code)
    persist(() => ctx.store.delete('fav:' + code))
    paintFavs()
    toast(`${code} removed`, 'Undo', () => { if (!favs.some((x) => x.code === code)) { favs.push(f); favs.sort((a, b) => a.at - b.at); persist(() => ctx.store.put('fav:' + code, f)); staggerFavs = true; paintFavs() } })
  }

  // ── Bottom sheets ─────────────────────────────────────────────────────────
  let sheet = null
  function openSheet(title, body, onKey) {
    if (sheet) sheet.close(true)
    const layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim" data-close></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="grab"><span></span></div><div class="shh"><h3>${esc(title)}</h3><button class="ib" data-close aria-label="Close">${svg(I.x, 20)}</button></div>
      <div class="shb">${body}</div></div>`
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight
    layer.classList.add('open')
    const s = { layer, panel, body: layer.querySelector('.shb'), closed: false, onClose: null }
    const onK = onKey ? (e) => { if (!e.target.closest?.('input')) onKey(e) } : null
    if (onK) document.addEventListener('keydown', onK)
    s.close = (instant) => {
      if (s.closed) return
      s.closed = true
      if (onK) document.removeEventListener('keydown', onK)
      if (sheet === s) sheet = null
      layer.classList.remove('open')
      panel.style.transform = ''
      s.onClose?.()
      if (instant || reduced) layer.remove(); else later(() => layer.remove(), 340)
    }
    layer.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) s.close() })
    let sy = 0; let dy = 0; let dragging = false
    const down = (e) => { if (!e.target.closest('.grab,.shh') || e.target.closest('button')) return; dragging = true; sy = e.clientY; dy = 0; panel.classList.add('drag'); panel.setPointerCapture?.(e.pointerId) }
    const move = (e) => { if (!dragging) return; dy = Math.max(0, e.clientY - sy); panel.style.transform = `translateY(${dy}px)` }
    const up = () => { if (!dragging) return; dragging = false; panel.classList.remove('drag'); if (dy > 90) s.close(); else panel.style.transform = '' }
    panel.addEventListener('pointerdown', down); panel.addEventListener('pointermove', move)
    panel.addEventListener('pointerup', up); panel.addEventListener('pointercancel', up)
    sheet = s
    return s
  }

  function openKeypad() {
    let str = amountStr === '0' ? '' : amountStr
    const fd = fracOf(from)
    const QUICK = [10, 50, 100, 500, 1000]
    const s = openSheet(`Amount in ${from}`, `
      <div class="kv"><div class="v" data-r="v"></div><div class="o" data-r="o"></div></div>
      <div class="qa">${QUICK.map((q) => `<button data-q="${q}">${esc(new Intl.NumberFormat(LOC).format(q))}</button>`).join('')}</div>
      <div class="kp">${['1', '2', '3', '4', '5', '6', '7', '8', '9', fd ? '.' : 'C', '0', '⌫'].map((k) => `<button class="k" data-k="${k}" aria-label="${k === '⌫' ? 'Delete' : k === '.' ? 'Decimal point' : k === 'C' ? 'Clear' : k}">${k === '⌫' ? svg(I.back, 26, 1.9) : k}</button>`).join('')}</div>
      <div class="sacts"><button class="btn" data-r="done">Convert</button></div>`,
    (e) => {
      if (/^[0-9]$/.test(e.key)) press(e.key)
      else if (e.key === '.' || e.key === ',') press('.')
      else if (e.key === 'Backspace') press('⌫')
      else if (e.key === 'Enter') done()
      else if (e.key === 'Escape') s.close()
    })
    const v = s.body.querySelector('[data-r=v]'); const o = s.body.querySelector('[data-r=o]')
    function show() {
      const [ip, dp] = str.split('.')
      const num = new Intl.NumberFormat(LOC).format(Number(ip || 0)) + (dp !== undefined ? '.' + dp : '')
      const sym = symOf(from)
      v.innerHTML = `<span class="s">${esc(sym)}</span>${esc(num)}`
      v.style.fontSize = (num.length <= 9 ? 46 : num.length <= 13 ? 36 : 28) + 'px'
      const n = Number(str || 0); const r = rate()
      o.textContent = latest && Number.isFinite(r) ? `≈ ${money(n * r, to)}` : ''
    }
    function press(k) {
      if (k === '⌫') str = str.slice(0, -1)
      else if (k === 'C') str = ''
      else if (k === '.') { if (!fd || str.includes('.')) return; str = (str || '0') + '.' }
      else {
        const [a, b] = str.split('.')
        if (b !== undefined && b.length >= fd) return
        if (b === undefined && (a || '').length >= 12) return
        str = str === '0' ? k : str + k
      }
      show()
      v.classList.remove('pulse'); void v.offsetWidth; if (!reduced) v.classList.add('pulse')
    }
    function done() {
      const n = Number(str || 0)
      amountStr = Number.isFinite(n) ? (str.replace(/\.$/, '') || '0') : '0'
      st.touched = true
      s.close(); savePrefs(); paintTicket(); paintFavs()
    }
    s.body.addEventListener('click', (e) => {
      const k = e.target.closest('[data-k]'); if (k) return press(k.dataset.k)
      const q = e.target.closest('[data-q]'); if (q) { str = q.dataset.q; show(); return done() }
      if (e.target.closest('[data-r=done]')) done()
    })
    show()
  }

  function openPicker(mode) {
    // mode: 'from' | 'to' | 'fav'
    const title = mode === 'from' ? 'Convert from' : mode === 'to' ? 'Convert to' : 'Add favourites'
    const s = openSheet(title, `<div class="srch">${svg(I.search, 18)}<input type="search" data-r="q" placeholder="Search currency or code" autocomplete="off" autocapitalize="characters" enterkeyhint="search" aria-label="Search currencies"></div><div data-r="list"></div>`)
    s.panel.style.height = '86%'
    const listEl = s.body.querySelector('[data-r=list]'); const q = s.body.querySelector('[data-r=q]')
    const cur = mode === 'from' ? from : mode === 'to' ? to : null
    function row(c) {
      const isFav = favs.some((f) => f.code === c)
      const r = rate(from, c)
      const extra = mode === 'from' ? '' : c === from ? '<span class="px mut">base</span>' : latest && Number.isFinite(r) ? `<span class="px mut">${esc(rateFmt(r))}</span>` : ''
      return `<div class="pr${c === cur ? ' sel' : ''}"><button class="pk" data-c="${esc(c)}">${badge(c, 36)}<span class="pl"><div class="pc">${esc(c)}</div><div class="pn mut">${esc(nameOf(c))}</div></span>${extra}</button>
        <button class="st${isFav ? ' on' : ''}" data-star="${esc(c)}" aria-label="${isFav ? 'Unpin' : 'Pin'} ${esc(c)}" aria-pressed="${isFav}">${svg(I.star, 22, 1.8)}</button></div>`
    }
    function paint() {
      const term = q.value.trim().toLowerCase()
      const all = codes().filter((c) => !term || c.toLowerCase().includes(term) || nameOf(c).toLowerCase().includes(term))
      const favSet = new Set(favs.map((f) => f.code))
      const fl = favs.map((f) => f.code).filter((c) => all.includes(c))
      const rest = mode === 'fav' ? all : all.filter((c) => !favSet.has(c))
      if (!all.length) { listEl.innerHTML = `<div class="none mut">${latest ? `No currency matches “${esc(q.value.trim())}”.` : 'Rates are still loading…'}</div>`; return }
      const per = mode !== 'from' && latest ? `<i>per 1 ${esc(from)}</i>` : ''
      listEl.innerHTML = (mode !== 'fav' && fl.length ? `<div class="grp mut"><span>Favourites</span>${per}</div>${fl.map(row).join('')}` : '') +
        `<div class="grp mut"><span>${mode === 'fav' ? `${favs.length} of ${MAX_FAVS} pinned` : 'All currencies'}</span>${mode !== 'fav' && fl.length ? '' : per}</div>${rest.map(row).join('')}`
    }
    s.body.addEventListener('click', (e) => {
      const st2 = e.target.closest('[data-star]')
      if (st2) {
        const c = st2.dataset.star
        if (favs.some((f) => f.code === c)) { favs = favs.filter((f) => f.code !== c); persist(() => ctx.store.delete('fav:' + c)) } else if (addFav(c, true) === false) return
        paint()
        const nb = listEl.querySelector(`[data-star="${c}"]`); if (nb && !reduced) nb.classList.add('pop')
        staggerFavs = true; paintFavs()
        return
      }
      const pk = e.target.closest('[data-c]'); if (!pk) return
      const c = pk.dataset.c
      if (mode === 'fav') { pk.parentElement.querySelector('[data-star]').click(); return }
      s.close()
      setPair(mode === 'from' ? c : (c === from ? to : from), mode === 'to' ? c : (c === to ? from : to))
    })
    q.addEventListener('input', paint)
    paint()
  }

  function setPair(a, b, viaSwap = false) {
    if (a === b) return
    const changedFrom = a !== from
    from = a; to = b
    savePrefs()
    if (changedFrom && !viaSwap) staggerFavs = true
    // a new currency (outside the loaded series) needs the history: fetch, otherwise instant
    loadSeries(range); if (range !== '1M') loadSeries('1M')
    paintTicket(!changedFrom || viaSwap); paintChart(); paintFavs(); placeSwap()
  }
  function swap() {
    const tk = $('ticket'); const btn = $('swap')
    swapTurns++
    btn.querySelector('svg').style.transform = `rotate(${swapTurns * 180}deg)`
    if (reduced || ctx.paused) { shownOut = NaN; setPair(to, from, true); return }
    tk.classList.add('sw')
    later(() => { shownOut = NaN; setPair(to, from, true); tk.classList.remove('sw') }, 170)
  }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    const t = e.target
    if (t.closest('[data-act=toast]')) { const a = toastAction; hideToastNow(); a?.(); return }
    if (t.closest('.layer')) return
    const act = t.closest('[data-act]')?.dataset.act
    if (act === 'refresh' || act === 'retry') return refresh(true)
    if (act === 'retry-series') return loadSeries(range, true)
    if (act === 'swap') return swap()
    if (act === 'keypad') return openKeypad()
    if (act === 'add-fav') return openPicker('fav')
    if (act === 'edit') { editing = !editing; paintFavs(); return }
    if (act === 'popular') {
      POPULAR.filter((c) => c !== from).slice(0, 3).forEach((c) => addFav(c, true))
      staggerFavs = true; paintFavs(); toast('Added 3 favourites'); return
    }
    const rm = t.closest('[data-rm]'); if (rm) { removeFav(rm.dataset.rm); return }
    const pick = t.closest('[data-pick]'); if (pick) return openPicker(pick.dataset.pick)
    const rg = t.closest('[data-range]')
    if (rg) { if (rg.dataset.range !== range) { range = rg.dataset.range; savePrefs(); paintChart(); loadSeries(range) } return }
    const fav = t.closest('[data-fav]')
    if (fav && !editing) { const c = fav.dataset.fav; if (c !== to) setPair(from, c); $('scroll').scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' }) }
  })
  // chart scrub (horizontal drags; vertical pans still scroll the page)
  let scrubbing = false
  app.addEventListener('pointerdown', (e) => { if (e.target.closest('[data-r=plot]') && chartPts.length) { scrubbing = true; scrubAt(e.clientX) } })
  app.addEventListener('pointermove', (e) => { if (scrubbing) scrubAt(e.clientX) })
  const stopScrub = () => { if (scrubbing) { scrubbing = false; endScrub() } }
  app.addEventListener('pointerup', stopScrub); app.addEventListener('pointercancel', stopScrub); app.addEventListener('pointerleave', stopScrub)

  let ro = null
  if (typeof ResizeObserver === 'function') {
    let lastW = 0
    ro = new ResizeObserver(() => { const w = $('plot')?.clientWidth || 0; if (w && Math.abs(w - lastW) > 2) { lastW = w; if (chartPts.length) paintChart() } placeSwap() })
    ro.observe(app)
  }

  async function refresh(force) {
    const had = !!latest && !stale
    await loadLatest(force)
    if (!alive) return
    if (!latest) { paintError(); return }
    if (!$('ticket')) buildMain()
    if (force && stale) toast("Still can't reach the rate service")
    else if (force && had) toast(`Rates up to date · ${DAY_FMT.format(parseISO(latest.date))}`)
    shownOut = NaN
    paintAll(false)
    loadSeries(range, force && !stale); if (range !== '1M') loadSeries('1M', force && !stale)
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange?.(() => { applyTheme(); if ($('ticket')) paintChart() })
  const offPause = ctx.onPause?.(() => { flushTweens(); flushTimers(); hideToastNow(); stopScrub() })
  const offResume = ctx.onResume?.(() => { if (Date.now() - lastFetch > 30 * 60e3) refresh(false) })
  ctx.onCleanup(() => {
    alive = false
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    tweens.clear()
    for (const t of timers.keys()) clearTimeout(t)
    timers.clear()
    ro?.disconnect()
    sheet?.close(true)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Boot ──────────────────────────────────────────────────────────────────
  // The shell (skeleton ticket, chart and rows) is already on screen before the first await.
  paintTicket(false); paintChart(); paintHeader(); placeSwap()
  $('favs').innerHTML = [0, 1, 2].map(() => `<div class="fav"><span class="sk" style="width:40px;height:40px;border-radius:50%"></span><span class="fl"><span class="sk" style="width:60px;height:14px"></span></span><span class="sk" style="width:80px;height:18px"></span></div>`).join('')
  const namesP = loadNames()
  await Promise.all([loadFavs(), loadLatest(false)])
  if (!alive) return
  if (!latest) { paintError(); namesP.catch(() => {}); return }
  paintAll(false)
  await Promise.all([loadSeries(range), range !== '1M' ? loadSeries('1M') : null, namesP])
}
