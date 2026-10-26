// nexow:mobile-ready
// Loan Calculator — the monthly payment of any fixed-rate loan, where every dollar of it goes,
// and how an extra payment each month moves the payoff date. A navy "statement slab" holds the
// payment with a principal / interest ring; four tactile inputs (amount, APR, term, extra) drive
// a scrubbable amortization chart (remaining balance against interest paid so far, or a stacked
// principal / interest bar per calendar year) and a year-by-year schedule that opens into months.
// Save loans to compare them side by side with the one on screen.
//
// MATH: standard annuity, payment = P·r / (1 − (1 + r)^−n), r = APR / 12; r = 0 → P / n.
//   Each month: interest = balance · r, principal = payment − interest + extra (capped at the
//   balance), so an extra payment shortens the loan instead of lowering the payment.
//
// STORAGE (ctx.store — one key per saved loan, so devices never clobber each other)
//   loan:<id> -> { name, amount, rate, months, extra, start: 'YYYY-MM', kind, at, sample?: true }
//   meta      -> { seeded: true }   the two example comparisons are only ever added once
// ctx.state keeps the loan on screen and UI prefs: loan, example (the first-run example is
//   showing), cleared, cur (currency code), chart ('bal' | 'yr'), allYears.
// Nothing touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('lnw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  let alive = true
  ctx.onCleanup(() => { alive = false; cleanups.forEach((f) => { try { f() } catch {} }) })
  // Every pending timeout is tracked in one set (and forgets itself when it fires), so slider
  // drags that re-arm the persist timer many times a second never grow the cleanup list.
  const timers = new Set()
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (alive) fn() }, ms); timers.add(id); return id }
  const unlater = (id) => { if (id) { clearTimeout(id); timers.delete(id) } }
  cleanups.push(() => { timers.forEach((id) => clearTimeout(id)); timers.clear() })

  // ───────────────────────── palette ─────────────────────────
  const hexRgb = (h) => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h || '').trim())
    if (!m) return null
    let s = m[1]
    if (s.length === 3) s = s.split('').map((c) => c + c).join('')
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]
  }
  const mix = (a, b, t) => {
    const x = hexRgb(a), y = hexRgb(b)
    if (!x || !y) return t < 0.5 ? a : b
    return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')
  }
  let dark = false
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: statement navy ink + burnished copper for interest, on warm paper.
    const ink = dark ? '#8fb2ff' : '#1d3a6e'
    const cu = dark ? '#ff9a52' : '#c8641f'
    const bg = dark ? mix(bg0, '#0b1222', 0.6) : mix(bg0, '#f3ede3', 0.85)
    const sf = dark ? mix(bg, '#ffffff', 0.05) : '#fffdf9'
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.09) : mix('#ffffff', '#e9dfcf', 0.55),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.48),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#3b2a14', 0.1),
      '--grid': dark ? mix(bg, tx, 0.1) : mix('#ffffff', '#3b2a14', 0.08),
      '--ink': ink,
      '--cu': cu,
      '--cu-soft': dark ? mix(bg, cu, 0.2) : mix('#ffffff', cu, 0.13),
      '--ink-soft': dark ? mix(bg, ink, 0.18) : mix('#ffffff', ink, 0.1),
      '--on-cu': dark ? '#2a1405' : '#ffffff',
      '--good': dark ? '#5fdca3' : '#13875a',
      '--slab': dark ? 'linear-gradient(155deg,#16233f 0%,#0f1830 70%)' : 'linear-gradient(155deg,#1f3c70 0%,#142a52 72%)',
      '--slab-bd': dark ? `1px solid ${mix(bg, '#8fb2ff', 0.22)}` : '1px solid transparent',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(60,40,10,.05), 0 8px 26px rgba(60,40,10,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(20,24,40,.34)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const pad = (n) => String(n).padStart(2, '0')
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const fmtMonY = new Intl.DateTimeFormat(LOC, { month: 'short', year: 'numeric' })
  const fmtMon = new Intl.DateTimeFormat(LOC, { month: 'short' })
  const nfRate = new Intl.NumberFormat(LOC, { minimumFractionDigits: 2, maximumFractionDigits: 3 })
  const nfPct = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const CURS = [['USD', 'US dollar'], ['EUR', 'Euro'], ['GBP', 'British pound'], ['CAD', 'Canadian dollar'], ['AUD', 'Australian dollar'], ['CHF', 'Swiss franc'], ['JPY', 'Japanese yen'], ['INR', 'Indian rupee']]
  const S0 = (ctx.state && typeof ctx.state === 'object') ? ctx.state : {}
  let cur = CURS.some((c) => c[0] === S0.cur) ? S0.cur : 'USD'
  const fmtCache = new Map()
  const nf = (dp, compact) => {
    const k = cur + dp + (compact ? 'c' : '')
    if (!fmtCache.has(k)) {
      const d = cur === 'JPY' ? 0 : dp
      fmtCache.set(k, new Intl.NumberFormat(LOC, compact
        ? { style: 'currency', currency: cur, notation: 'compact', maximumFractionDigits: 1 }
        : { style: 'currency', currency: cur, minimumFractionDigits: d, maximumFractionDigits: d }))
    }
    return fmtCache.get(k)
  }
  const money = (v, dp = 0) => nf(dp).format(Math.abs(v) < 0.005 ? 0 : v)
  const moneyC = (v) => nf(0, true).format(v)
  const symbol = () => { try { return nf(0).formatToParts(0).find((p) => p.type === 'currency')?.value || '$' } catch { return '$' } }
  const ymNow = () => { const d = new Date(); const n = new Date(d.getFullYear(), d.getMonth() + 1, 1); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}` }
  const ymDate = (ym, add = 0) => { const [y, m] = String(ym).split('-').map(Number); return new Date(y || 2026, (m || 1) - 1 + add, 1) }
  const validYm = (s) => /^\d{4}-\d{2}$/.test(String(s || ''))
  const termText = (mo, short) => {
    const y = Math.floor(mo / 12), m = mo % 12
    if (!m) return short ? `${y} yr` : `${y} year${y === 1 ? '' : 's'}`
    if (!y) return `${m} mo`
    return `${y} yr ${m} mo`
  }
  const durText = (mo) => { const y = Math.floor(mo / 12), m = mo % 12; return [y && `${y} yr`, m && `${m} mo`].filter(Boolean).join(' ') || '0 mo' }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    home: '<path d="M4 11l8-6.5 8 6.5M6.5 9.5V19h11V9.5"/><path d="M10 19v-5h4v5"/>',
    car: '<path d="M5 16.5V12l2-5h10l2 5v4.5M3.5 12h17M7 16.5v2M17 16.5v2"/><circle cx="8" cy="14" r=".6"/><circle cx="16" cy="14" r=".6"/>',
    cap: '<path d="M2.5 9.5L12 5l9.5 4.5L12 14z"/><path d="M6.5 11.5v4c1.5 1.4 3.5 2 5.5 2s4-.6 5.5-2v-4M21.5 9.5v5"/>',
    wallet: '<rect x="3.5" y="6.5" width="17" height="12.5" rx="3"/><path d="M3.5 10h17M15.5 14.5h1.5"/><path d="M6 6.5l9-2.5 1 2.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    l: '<path d="M14.5 6l-6 6 6 6"/>',
    r: '<path d="M9.5 6l6 6-6 6"/>',
    chev: '<path d="M8 10l4 4 4-4"/>',
    save: '<path d="M6.5 4h11v16l-5.5-4-5.5 4z"/>',
    spark: '<path d="M12 4v3M12 17v3M4 12h3M17 12h3M6.5 6.5l2 2M15.5 15.5l2 2M6.5 17.5l2-2M15.5 8.5l2-2"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    bolt: '<path d="M13 3L5.5 13.5H11L10 21l7.5-10.5H12z"/>'
  }
  const PRESETS = {
    home: { name: 'Home loan', kind: 'home', amount: 350000, rate: 6.5, months: 360, icon: I.home, label: 'Home' },
    car: { name: 'Car loan', kind: 'car', amount: 32000, rate: 7.2, months: 60, icon: I.car, label: 'Car' },
    student: { name: 'Student loan', kind: 'student', amount: 28000, rate: 5.5, months: 120, icon: I.cap, label: 'Student' },
    personal: { name: 'Personal loan', kind: 'personal', amount: 12000, rate: 11.9, months: 36, icon: I.wallet, label: 'Personal' }
  }
  const num = (v, a, b, d) => { const n = Number(v); return Number.isFinite(n) ? clamp(n, a, b) : d }
  const sanitize = (l) => {
    if (!l || typeof l !== 'object') return null
    return {
      name: String(l.name || 'My loan').slice(0, 40),
      kind: PRESETS[l.kind] ? l.kind : 'other',
      amount: num(l.amount, 0, 1e9, 0),
      rate: num(l.rate, 0, 50, 0),
      months: Math.round(num(l.months, 1, 600, 360)),
      extra: num(l.extra, 0, 1e8, 0),
      start: validYm(l.start) ? l.start : ymNow()
    }
  }
  const fromPreset = (k) => { const p = PRESETS[k]; return { name: p.name, kind: p.kind, amount: p.amount, rate: p.rate, months: p.months, extra: 0, start: ymNow() } }

  // ───────────────────────── model ─────────────────────────
  let loan = sanitize(S0.loan)
  let example = !!S0.example
  let cleared = !!S0.cleared
  if (!loan) { if (cleared) { loan = { ...fromPreset('home'), amount: 0, name: 'My loan', kind: 'other' }; example = false } else { loan = fromPreset('home'); example = true } }
  let chartMode = S0.chart === 'yr' ? 'yr' : 'bal'
  let allYears = !!S0.allYears
  const openYears = new Set()

  function amortize(P, apr, months, extra, start) {
    const r = apr / 1200
    const pmt = P <= 0 ? 0 : r > 0 ? (P * r) / (1 - Math.pow(1 + r, -months)) : P / months
    const rows = []
    let bal = P, totI = 0, cross = null
    for (let m = 1; m <= months && bal > 0.005; m++) {
      const i = bal * r
      let pr = pmt - i + extra
      if (pr > bal) pr = bal
      bal -= pr; totI += i
      if (cross === null && pr > i && m > 1 && rows[m - 2] && rows[m - 2].pr <= rows[m - 2].i) cross = m
      rows.push({ m, i, pr, bal: bal < 0.005 ? 0 : bal, ti: totI })
    }
    // calendar-year groups
    const years = []
    rows.forEach((row, k) => {
      const d = ymDate(start, k)
      const y = d.getFullYear()
      let g = years[years.length - 1]
      if (!g || g.y !== y) { g = { y, pr: 0, i: 0, bal: 0, rows: [] }; years.push(g) }
      g.pr += row.pr; g.i += row.i; g.bal = row.bal; g.rows.push({ ...row, d })
    })
    return { P, pmt, rows, years, totI, tot: P + totI, n: rows.length, cross }
  }
  let calc, base
  function compute() {
    calc = amortize(loan.amount, loan.rate, loan.months, loan.extra, loan.start)
    base = loan.extra > 0 ? amortize(loan.amount, loan.rate, loan.months, 0, loan.start) : calc
  }
  const isEmpty = () => !(loan.amount > 0)

  let persistT = 0
  function persist() {
    unlater(persistT)
    persistT = later(() => { try { ctx.setState({ loan, example, cleared, cur, chart: chartMode, allYears }) } catch {} }, 250)
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'ln-app'
  const FIELDS = {
    amount: { label: 'Loan amount', min: 1000, max: 2000000, curve: 2.4 },
    rate: { label: 'Interest rate (APR)', min: 0, max: 20, curve: 1 },
    extra: { label: 'Extra each month', min: 0, max: 1000, curve: 1.6 }
  }
  const fieldHtml = (f, ticks) => `
<div class="fld" data-f="${f}">
  <div class="fl"><label for="ln-${f}">${FIELDS[f].label}</label><input id="ln-${f}" class="fv" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" spellcheck="false"></div>
  <div class="sl" data-sl="${f}" role="slider" tabindex="0" aria-label="${FIELDS[f].label}"><div class="tr"><i class="fill"></i></div><i class="th"></i></div>
  <div class="ticks">${ticks}</div>
</div>`
  app.innerHTML = `
<style>
#root.lnw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.lnw>#ln-app{overflow:hidden!important;min-height:0}
#ln-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
#ln-app input{-webkit-user-select:text;user-select:text}
#ln-app *{box-sizing:border-box}
#root #ln-app [hidden]{display:none!important}
#ln-app button,#root #ln-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s,background .2s,color .2s;touch-action:manipulation}
#root #ln-app svg{max-height:none!important;max-width:none!important}
#root #ln-app :is(h1,h2,h3,p,label,li){overflow-wrap:normal}
#root #ln-app :is(.chip,.seg button,.cta,.ghost,.iconbtn,.yr,.sc,.term button,.mstep,.curbtn,.cur-row,.more,.bn button):active{transform:scale(.965)}
#ln-app .ic{width:20px;height:20px;flex:none}
#ln-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#ln-app .hd{display:flex;align-items:center;gap:10px;padding:2px 2px 12px}
#ln-app .hd .t{flex:1;min-width:0}
#ln-app .hd h1{margin:0;font-size:26px;line-height:1.1;font-weight:800;letter-spacing:-.02em}
#ln-app .hd p{margin:3px 0 0;font-size:13px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #ln-app .curbtn{height:40px;padding:0 12px 0 14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);display:flex;align-items:center;gap:4px;font-size:14px;font-weight:700}
#ln-app .curbtn .ic{width:16px;height:16px;color:var(--mu)}
/* example banner */
#ln-app .bn{display:flex;align-items:center;gap:10px;margin:0 0 12px;padding:8px 8px 8px 12px;border-radius:16px;background:var(--cu-soft);color:var(--tx);font-size:13.5px;animation:ln-in .4s both}
#ln-app .bn .tag{flex:none;font-style:normal;font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--on-cu);background:var(--cu);border-radius:7px;padding:3px 6px}
#ln-app .bn span{flex:1;min-width:0;line-height:1.3}
#root #ln-app .bn button{flex:none;height:34px;padding:0 13px;border-radius:17px;background:var(--sf);font-weight:700;font-size:13.5px;color:var(--cu)}
/* hero slab */
#ln-app .hero{position:relative;border-radius:24px;padding:18px 18px 14px;background:var(--slab);border:var(--slab-bd);color:#f3f6ff;box-shadow:${'0 14px 34px rgba(16,32,70,.22)'};overflow:hidden;isolation:isolate}
#ln-app .hero::before{content:"";position:absolute;inset:0;z-index:-1;background:radial-gradient(120% 80% at 100% 0%,rgba(255,154,82,.22),transparent 55%),repeating-linear-gradient(0deg,rgba(255,255,255,.035) 0 1px,transparent 1px 22px)}
#ln-app .h-top{display:flex;align-items:center;gap:12px}
#ln-app .h-l{flex:1;min-width:0}
#ln-app .lab{font-size:12px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:rgba(230,236,255,.66)}
#ln-app .big{display:flex;align-items:baseline;margin-top:4px;white-space:nowrap;font-weight:800;letter-spacing:-.03em;line-height:1}
#ln-app .big .bd{font-size:44px}
#ln-app .big .bc{font-size:22px;color:rgba(240,244,255,.7);margin-left:1px}
#ln-app .big .pm{font-size:15px;font-weight:650;color:rgba(230,236,255,.6);margin-left:6px;letter-spacing:0}
#ln-app .h-sub{margin-top:8px;font-size:13px;color:rgba(230,236,255,.74);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ln-app .h-sub b{color:#fff;font-weight:700;white-space:nowrap}
#ln-app .ring{position:relative;flex:none;width:92px;height:92px}
#ln-app .ring svg{width:92px;height:92px;transform:rotate(-90deg)}
#ln-app .ring circle{fill:none;stroke-width:11;transition:stroke-dasharray .6s cubic-bezier(.2,.8,.2,1),stroke-dashoffset .6s cubic-bezier(.2,.8,.2,1)}
#ln-app .ring .r0{stroke:rgba(255,255,255,.1)}
#ln-app .ring .rp{stroke:#9db9ff}
#ln-app .ring .ri{stroke:#ff9a52}
#ln-app .ring .rc{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1}
#ln-app .ring .rc b{font-size:19px;font-weight:800;letter-spacing:-.02em}
#ln-app .ring .rc span{font-size:10.5px;color:rgba(230,236,255,.66);margin-top:3px;font-weight:600}
#ln-app .h-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid rgba(255,255,255,.12)}
#ln-app .h-stats div{min-width:0}
#ln-app .h-stats span{display:flex;align-items:center;gap:5px;font-size:11.5px;color:rgba(230,236,255,.62);font-weight:600;white-space:nowrap}
#ln-app .h-stats span i{width:8px;height:8px;border-radius:3px;flex:none}
#ln-app .h-stats b{display:block;margin-top:3px;font-size:16px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-.01em}
#ln-app .save-chip{display:flex;align-items:center;gap:8px;margin-top:12px;padding:9px 12px;border-radius:14px;background:rgba(95,220,163,.14);color:#c9f7e2;font-size:13px;line-height:1.3}
#ln-app .save-chip .ic{width:17px;height:17px;color:#6fe3ad}
#ln-app .save-chip b{color:#fff}
#ln-app .mini{display:none;width:100%;height:46px;margin-top:10px}
#ln-app .h-empty{display:none}
#ln-app.empty .h-full{display:none}
#ln-app.empty .h-empty{display:block}
#ln-app .h-empty h2{margin:6px 0 4px;font-size:24px;font-weight:800;letter-spacing:-.02em}
#ln-app .h-empty p{margin:0 0 12px;font-size:14px;color:rgba(230,236,255,.72)}
#ln-app .h-empty .row{display:flex;gap:8px;flex-wrap:wrap}
#root #ln-app .h-empty button{height:40px;padding:0 14px;border-radius:20px;background:rgba(255,255,255,.12);color:#fff;font-weight:700;font-size:14px;display:flex;align-items:center;gap:6px}
#ln-app .h-empty button .ic{width:17px;height:17px}
#root #ln-app .h-empty button.pri{background:#ff9a52;color:#2a1405}
/* cards */
#ln-app .card{margin-top:12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);padding:16px}
#ln-app .card h3{margin:0;font-size:17px;font-weight:780;letter-spacing:-.01em}
#ln-app .c-hd{display:flex;align-items:center;gap:10px;min-height:32px}
#ln-app .c-hd h3{flex:1;min-width:0}
#ln-app .c-sub{font-size:12.5px;color:var(--mu);font-weight:600}
#root #ln-app .qs{max-width:none!important;display:flex;gap:8px;overflow-x:auto;scrollbar-width:none;margin:-2px -16px 6px;padding:2px 16px 8px}
#ln-app .qs::-webkit-scrollbar{display:none}
#root #ln-app .chip{flex:none;height:38px;padding:0 13px 0 10px;border-radius:19px;background:var(--sf2);display:flex;align-items:center;gap:6px;font-size:14px;font-weight:650;color:var(--tx)}
#ln-app .chip .ic{width:18px;height:18px;color:var(--ink)}
#root #ln-app .chip.on{background:var(--ink);color:var(--sf)}
#root #ln-app .chip.on .ic{color:var(--sf)}
#ln-app .fld{padding:10px 0 4px;border-top:1px solid var(--hair)}
#ln-app .fld:first-of-type{border-top:0}
#ln-app .fl{display:flex;align-items:center;gap:10px}
#ln-app .fl label{flex:1;min-width:0;font-size:14px;color:var(--mu);font-weight:600;white-space:nowrap}
#root #ln-app .fv{width:9.5em;min-width:0;height:42px;min-height:42px;padding:0 10px;margin-right:-10px;border:0;border-radius:12px;background:transparent;color:var(--tx);font:inherit;font-size:22px!important;font-weight:780;letter-spacing:-.02em;text-align:right;outline:none;transition:background .2s}
#root #ln-app .fv:focus{background:var(--sf2)}
#ln-app .sl{position:relative;height:36px;margin:2px 4px 0;touch-action:pan-y;cursor:pointer;outline:none}
#ln-app .sl .tr{position:absolute;left:0;right:0;top:15px;height:6px;border-radius:3px;background:var(--sf2);overflow:hidden}
#ln-app .sl .fill{position:absolute;left:0;top:0;bottom:0;width:0;background:linear-gradient(90deg,var(--ink),var(--cu));border-radius:3px}
#ln-app .sl .th{position:absolute;top:6px;left:0;width:24px;height:24px;margin-left:-12px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25),0 0 0 4px var(--cu-soft);transition:transform .15s}
#ln-app .sl.drag .th{transform:scale(1.18)}
#ln-app .sl:focus-visible .th{box-shadow:0 0 0 3px var(--cu)}
#ln-app .ticks{display:flex;justify-content:space-between;margin:-4px 2px 4px;font-size:11px;color:var(--mu);font-weight:600}
#ln-app .term{display:flex;gap:6px;margin:6px 0 8px}
#root #ln-app .term button{flex:1;min-width:0;height:38px;border-radius:12px;background:var(--sf2);font-size:14px;font-weight:700;color:var(--tx)}
#root #ln-app .term button.on{background:var(--ink);color:var(--sf)}
#ln-app .strow{display:flex;align-items:center;gap:8px;padding:10px 0 2px;border-top:1px solid var(--hair)}
#ln-app .strow label{flex:1;font-size:14px;color:var(--mu);font-weight:600}
#root #ln-app .mstep{width:40px;height:40px;border-radius:20px;background:var(--sf2);display:flex;align-items:center;justify-content:center}
#ln-app .mstep .ic{width:18px;height:18px}
#ln-app .stv{min-width:92px;text-align:center;font-size:17px;font-weight:750}
/* chart */
#ln-app .seg{display:flex;padding:3px;border-radius:13px;background:var(--sf2)}
#root #ln-app .seg button{height:32px;padding:0 12px;border-radius:10px;font-size:13px;font-weight:700;color:var(--mu)}
#root #ln-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#ln-app .readout{min-height:40px;margin:10px 0 4px;font-size:13.5px;line-height:1.35;color:var(--mu)}
#ln-app .readout b{color:var(--tx);font-weight:750}
#ln-app .readout .k{display:block;font-size:12px;font-weight:700;color:var(--mu);text-transform:uppercase;letter-spacing:.06em;margin-bottom:1px}
#ln-app .chartbox{position:relative;height:200px;margin:0 -4px;touch-action:pan-y}
#ln-app .chartbox svg{display:block;width:100%;height:200px}
#ln-app .g-grid{stroke:var(--grid);stroke-width:1}
#ln-app .g-lbl{fill:var(--mu);font-size:10.5px;font-weight:600;font-family:inherit}
#ln-app .g-area{fill:url(#ln-grad)}
#ln-app .g-s0{stop-color:var(--cu);stop-opacity:.34}
#ln-app .g-s1{stop-color:var(--cu);stop-opacity:.02}
#ln-app .g-bal{fill:none;stroke:var(--cu);stroke-width:2.6;stroke-linejoin:round}
#ln-app .g-int{fill:none;stroke:var(--ink);stroke-width:2.2;stroke-linejoin:round}
#ln-app .g-base{fill:none;stroke:var(--mu);stroke-width:1.6;stroke-dasharray:4 4;opacity:.8}
#ln-app .g-bp{fill:var(--ink)}
#ln-app .g-bi{fill:var(--cu)}
#ln-app .g-dim{opacity:.35}
#ln-app .g-cur{stroke:var(--tx);stroke-width:1;opacity:.5}
#ln-app .g-dot{stroke:var(--sf);stroke-width:2.5}
#ln-app .g-cross{fill:var(--sf);stroke:var(--ink);stroke-width:2}
#ln-app .draw{stroke-dasharray:2400;stroke-dashoffset:2400;animation:ln-draw 1.1s cubic-bezier(.3,.7,.2,1) forwards}
#ln-app .legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:8px;font-size:12px;color:var(--mu);font-weight:600}
#ln-app .legend span{display:flex;align-items:center;gap:6px;white-space:nowrap}
#ln-app .legend i{width:14px;height:4px;border-radius:2px}
#ln-app .legend i.sq{width:10px;height:10px;border-radius:3px}
#ln-app .legend i.dash{background:repeating-linear-gradient(90deg,var(--mu) 0 4px,transparent 4px 7px)!important}
/* schedule table */
#ln-app .tb{margin-top:10px}
#ln-app .th-row,#ln-app .yr,#ln-app .mo,#ln-app .tot{display:grid;grid-template-columns:78px repeat(3,minmax(0,1fr));gap:4px;align-items:center}
#ln-app .th-row{padding:0 8px 6px;font-size:11px;font-weight:750;color:var(--mu);text-transform:uppercase;letter-spacing:.05em}
#ln-app .th-row span:not(:first-child),#ln-app .yr span:not(:first-child),#ln-app .mo span:not(:first-child){text-align:right}
#root #ln-app .yr{position:relative;width:100%;min-height:46px;padding:0 8px;border-radius:0;font-size:14px;text-align:left;border-top:1px solid var(--hair)}
#ln-app .yr span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ln-app .yr .y{display:flex;align-items:center;gap:3px;font-weight:750}
#ln-app .yr .y .ic{width:15px;height:15px;color:var(--mu);transition:transform .25s}
#ln-app .yr.open .y .ic{transform:rotate(180deg)}
#ln-app .yr .y small{font-size:10px;color:var(--mu);font-weight:650;margin-left:1px;letter-spacing:-.01em}
#ln-app .yr .pr{color:var(--ink);font-weight:650}
#ln-app .yr .in{color:var(--cu);font-weight:650}
#ln-app .yr .bar{position:absolute;left:8px;right:8px;bottom:5px;height:3px;border-radius:2px;background:var(--cu-soft);overflow:hidden;pointer-events:none}
#ln-app .yr .bar i{display:block;height:100%;background:var(--ink);opacity:.75;border-radius:2px}
#ln-app .mos{display:none;margin:0 0 6px;padding:4px 0;border-radius:12px;background:var(--sf2)}
#ln-app .mos.open{display:block;animation:ln-in .3s both}
#ln-app .mo{min-height:30px;padding:0 8px;font-size:12.5px;color:var(--mu)}
#ln-app .mo span:first-child{color:var(--tx);font-weight:600;padding-left:18px}
#ln-app .tot{padding:10px 8px 2px;border-top:2px solid var(--hair);font-size:14px;font-weight:800}
#ln-app .tot span:not(:first-child){text-align:right}
#root #ln-app .more{width:100%;height:42px;margin-top:6px;border-radius:12px;background:var(--sf2);font-size:14px;font-weight:700;color:var(--ink)}
/* compare */
#ln-app .sc-list{display:flex;flex-direction:column;gap:8px;margin-top:10px}
#root #ln-app .sc{position:relative;display:flex;align-items:center;gap:6px;width:100%;min-height:64px;padding:11px 2px 11px 14px;border-radius:16px;background:var(--sf2);text-align:left;white-space:normal;animation:ln-in .35s both}
#ln-app .sc .sci{display:inline-flex;vertical-align:-3px;margin-right:5px;color:var(--ink)}
#ln-app .sc .sci .ic{width:15px;height:15px}
#ln-app .sc .scm{display:block;flex:1;min-width:0;overflow:hidden}
#ln-app .sc .scn{display:flex;align-items:baseline;gap:8px;font-size:15px;font-weight:750;white-space:nowrap;min-width:0}
#ln-app .sc .scn .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
#ln-app .sc .scn .pay{flex:none;font-size:15px;font-weight:800;letter-spacing:-.01em}
#ln-app .sc .scn .pay small{font-size:12px;font-weight:650;color:var(--mu);margin-left:1px}
#ln-app .sc .scd{display:block;font-size:12.5px;color:var(--mu);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ln-app .sc .scx{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:750;margin-top:4px;white-space:nowrap;overflow:hidden}
#ln-app .sc .scx em{font-style:normal;font-size:9.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--on-cu);background:var(--cu);border-radius:6px;padding:2px 5px;flex:none}
#ln-app .up{color:var(--cu)}
#ln-app .dn{color:var(--good)}
#ln-app .eq{color:var(--mu)}
#root #ln-app .iconbtn{width:40px;height:40px;border-radius:20px;display:flex;align-items:center;justify-content:center;color:var(--mu);flex:none}
#ln-app .iconbtn .ic{width:18px;height:18px}
#root #ln-app .cta{width:100%;height:50px;margin-top:12px;border-radius:16px;background:var(--ink);color:var(--sf);font-size:15.5px;font-weight:750;display:flex;align-items:center;justify-content:center;gap:8px}
#ln-app .cta .ic{width:18px;height:18px}
#root #ln-app .ghost{height:34px;padding:0 10px;border-radius:17px;font-size:13px;font-weight:700;color:var(--cu)}
#ln-app .sc-empty{margin-top:10px;padding:14px;border-radius:16px;border:1.5px dashed var(--hair);font-size:13.5px;color:var(--mu);text-align:center;line-height:1.4}
#ln-app .sk{height:64px;border-radius:16px;background:linear-gradient(90deg,var(--sf2) 0%,var(--hair) 50%,var(--sf2) 100%);background-size:200% 100%;animation:ln-sh 1.2s linear infinite}
#ln-app .err{margin-top:10px;padding:14px;border-radius:16px;background:var(--cu-soft);font-size:13.5px;display:flex;align-items:center;gap:10px}
#ln-app .err span{flex:1}
#root #ln-app .err button{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--cu);font-weight:750}
#ln-app .foot{margin:14px 4px 0;font-size:11.5px;color:var(--mu);line-height:1.45;text-align:center}
/* sheet */
#root #ln-app .layer{position:absolute;inset:0;z-index:20;max-width:none!important;max-height:none!important}
#ln-app .layer .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .28s}
#ln-app .layer.on .scrim{opacity:1}
#root #ln-app .sheet{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:86%!important;overflow:auto;border-radius:24px 24px 0 0;background:var(--sf);padding:0 16px max(20px,env(safe-area-inset-bottom));transform:translateY(105%);transition:transform .32s cubic-bezier(.2,.8,.2,1);box-shadow:0 -10px 40px rgba(0,0,0,.2)}
#root #ln-app .layer.on .sheet{transform:translateY(0)}
#ln-app .grip{display:flex;justify-content:center;padding:9px 0 4px;touch-action:none}
#ln-app .grip i{width:38px;height:5px;border-radius:3px;background:var(--hair)}
#ln-app .sh-hd{display:flex;align-items:center;gap:8px;padding:2px 0 10px;touch-action:none}
#ln-app .sh-hd h3{flex:1;margin:0;font-size:19px;font-weight:800}
#root #ln-app .sh-in{width:100%;height:52px;padding:0 14px;border-radius:14px;border:1.5px solid var(--hair);background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:650;outline:none}
#root #ln-app .sh-in:focus{border-color:var(--ink)}
#ln-app .sh-note{margin:10px 2px 0;font-size:13px;color:var(--mu)}
#root #ln-app .cur-row{display:flex;align-items:center;gap:12px;width:100%;height:52px;padding:0 12px;border-radius:14px;text-align:left;font-size:15.5px}
#root #ln-app .cur-row.on{background:var(--ink-soft)}
#ln-app .cur-row b{width:46px;font-weight:800}
#ln-app .cur-row span{flex:1;color:var(--mu)}
#ln-app .cur-row .ic{color:var(--ink);width:18px;height:18px}
/* toast */
#root #ln-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:48px;border-radius:22px;background:#13244a;color:#fff;font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #ln-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#ln-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:4px}
#root #ln-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ffb37f;font-weight:750}
#ln-app .toast.noact{padding-right:16px}
#ln-app .toast.noact button{display:none}
/* narrow phones */
#ln-app.narrow .big .bd{font-size:38px}
#ln-app.narrow .big .bc{font-size:19px}
#ln-app.narrow .big .pm{font-size:14px;margin-left:4px}
#ln-app.narrow .h-sub{font-size:12.5px;white-space:normal;line-height:1.3}
#ln-app.narrow .ring,#ln-app.narrow .ring svg{width:78px;height:78px}
#ln-app.narrow .ring .rc b{font-size:17px}
#ln-app.narrow .th-row,#ln-app.narrow .yr,#ln-app.narrow .mo,#ln-app.narrow .tot{grid-template-columns:58px repeat(3,minmax(0,1fr))}
#root #ln-app.narrow .yr,#ln-app.narrow .tot{font-size:12.5px}
#ln-app.narrow .th-row{font-size:10px;letter-spacing:.03em}
#ln-app.narrow .yr .y .ic{display:none}
#ln-app.narrow .yr .y{flex-direction:column;align-items:flex-start;gap:0;line-height:1.1}
#ln-app.narrow .yr .y small{margin:1px 0 0}
#ln-app.narrow .mo{font-size:11.5px}
#ln-app.narrow .mo span:first-child{padding-left:8px}
/* compact card */
#ln-app.compact .scroll{padding:10px 12px 12px}
#ln-app.compact .hd,#ln-app.compact .bn,#ln-app.compact .card,#ln-app.compact .foot,#ln-app.compact .save-chip{display:none}
#ln-app.compact .hero{padding:14px 16px 12px;border-radius:20px}
#ln-app.compact .big .bd{font-size:38px}
#ln-app.compact .h-stats{margin-top:12px;padding-top:10px}
#ln-app.compact .mini{display:block}
#ln-app.compact .ring,#ln-app.compact .ring svg{width:80px;height:80px}
.ln-stag>*{animation:ln-in .45s cubic-bezier(.2,.8,.2,1) both}
.ln-stag>*:nth-child(2){animation-delay:.04s}.ln-stag>*:nth-child(3){animation-delay:.08s}.ln-stag>*:nth-child(4){animation-delay:.12s}.ln-stag>*:nth-child(5){animation-delay:.16s}.ln-stag>*:nth-child(6){animation-delay:.2s}.ln-stag>*:nth-child(n+7){animation-delay:.24s}
@keyframes ln-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes ln-draw{to{stroke-dashoffset:0}}
@keyframes ln-sh{to{background-position:-200% 0}}
@keyframes ln-pop{0%{transform:scale(1)}40%{transform:scale(1.035)}100%{transform:scale(1)}}
#ln-app .pop{animation:ln-pop .35s ease}
@media (prefers-reduced-motion: reduce){#ln-app *,#ln-app *::before{animation:none!important;transition:none!important}#ln-app .draw{stroke-dashoffset:0}}
</style>
<div class="scroll">
  <header class="hd">
    <div class="t"><h1>Loan Calculator</h1><p class="hd-sub">Payment, interest and payoff</p></div>
    <button class="curbtn" data-act="cur" aria-label="Currency"><span class="cur-code">USD</span>${ic(I.chev)}</button>
  </header>
  <div class="bn" hidden><em class="tag">Example</em><span>Sample home loan. Change any number.</span><button data-act="clear-ex">Clear</button></div>
  <div class="ln-stag">
  <section class="hero">
    <div class="h-full">
      <div class="h-top">
        <div class="h-l">
          <div class="lab">Monthly payment</div>
          <div class="big"><span class="bd">$0</span><span class="bc">.00</span><span class="pm">/mo</span></div>
          <div class="h-sub"></div>
        </div>
        <div class="ring"><svg viewBox="0 0 100 100"><circle class="r0" cx="50" cy="50" r="42" pathLength="100"/><circle class="rp" cx="50" cy="50" r="42" pathLength="100" stroke-dasharray="0 100"/><circle class="ri" cx="50" cy="50" r="42" pathLength="100" stroke-dasharray="0 100"/></svg><div class="rc"><b class="r-pct">0%</b><span>interest</span></div></div>
      </div>
      <div class="h-stats">
        <div><span><i style="background:#9db9ff"></i>Principal</span><b class="s-pr"></b></div>
        <div><span><i style="background:#ff9a52"></i>Interest</span><b class="s-in"></b></div>
        <div><span>Total cost</span><b class="s-tot"></b></div>
      </div>
      <div class="save-chip" hidden>${ic(I.bolt)}<span class="sv-t"></span></div>
      <svg class="mini" preserveAspectRatio="none"></svg>
    </div>
    <div class="h-empty">
      <div class="lab">Monthly payment</div>
      <h2>What are you borrowing?</h2>
      <p>Type an amount below, or start from a typical loan.</p>
      <div class="row"><button class="pri" data-act="example">${ic(I.spark)}Try an example</button><button data-preset="car">${ic(I.car)}Car loan</button></div>
    </div>
  </section>
  <section class="card inputs">
    <div class="qs">${Object.keys(PRESETS).map((k) => `<button class="chip" data-preset="${k}">${ic(PRESETS[k].icon)}${PRESETS[k].label}</button>`).join('')}</div>
    ${fieldHtml('amount', '<span class="t-min">$1K</span><span class="t-max">$2M</span>')}
    ${fieldHtml('rate', '<span>0%</span><span>10%</span><span>20%</span>')}
    <div class="fld" data-f="months">
      <div class="fl"><label for="ln-months">Term</label><input id="ln-months" class="fv" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" spellcheck="false"></div>
      <div class="term">${[3, 5, 10, 15, 20, 30].map((y) => `<button data-term="${y * 12}">${y}y</button>`).join('')}</div>
    </div>
    ${fieldHtml('extra', '<span class="t-emin">None</span><span class="t-emax"></span>')}
    <div class="strow"><label>First payment</label><button class="mstep" data-act="m-" aria-label="Earlier">${ic(I.l)}</button><b class="stv"></b><button class="mstep" data-act="m+" aria-label="Later">${ic(I.r)}</button></div>
  </section>
  <section class="card chart-card">
    <div class="c-hd"><h3>Amortization</h3><div class="seg"><button data-chart="bal">Balance</button><button data-chart="yr">By year</button></div></div>
    <div class="readout"></div>
    <div class="chartbox"><svg class="chart" aria-label="Amortization chart"></svg></div>
    <div class="legend"></div>
  </section>
  <section class="card tb-card">
    <div class="c-hd"><h3>Schedule</h3><span class="c-sub tb-sub"></span></div>
    <div class="tb"></div>
  </section>
  <section class="card cmp-card">
    <div class="c-hd"><h3>Compare</h3><button class="ghost" data-act="clear-samples" hidden>Clear examples</button></div>
    <div class="sc-wrap"><div class="sc-list"><div class="sk"></div><div class="sk"></div></div></div>
    <button class="cta" data-act="save">${ic(I.save)}Save this loan</button>
  </section>
  </div>
  <p class="foot">Fixed-rate estimate with monthly compounding. Taxes, insurance and fees are not included.</p>
</div>
<div class="toast noact" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()
  const $ = (s) => app.querySelector(s)
  const $$ = (s) => [...app.querySelectorAll(s)]

  // ───────────────────────── fields & sliders ─────────────────────────
  const extraMax = () => {
    const p = calc && calc.pmt > 0 ? calc.pmt : 1000
    const raw = Math.max(100, p * 0.8)
    const step = raw > 2000 ? 500 : raw > 500 ? 100 : 50
    return Math.ceil(raw / step) * step
  }
  const range = (f) => f === 'extra' ? [0, extraMax()] : [FIELDS[f].min, FIELDS[f].max]
  const toT = (f, v) => { const [a, b] = range(f); return Math.pow(clamp((v - a) / (b - a), 0, 1), 1 / FIELDS[f].curve) }
  const snap = (f, v) => {
    if (f === 'rate') return Math.round(v * 20) / 20
    if (f === 'extra') { const s = range(f)[1] > 1500 ? 25 : 10; return Math.round(v / s) * s }
    const s = v < 10000 ? 100 : v < 100000 ? 500 : v < 1000000 ? 1000 : 5000
    return Math.round(v / s) * s
  }
  const fromT = (f, t) => { const [a, b] = range(f); return snap(f, a + (b - a) * Math.pow(clamp(t, 0, 1), FIELDS[f].curve)) }
  const display = (f) => {
    const v = loan[f]
    if (f === 'rate') return nfRate.format(v) + '%'
    if (f === 'months') return termText(v)
    if (f === 'extra' && !v) return money(0)
    return money(v)
  }
  const parseIn = (f, s) => {
    let t = String(s || '').trim().toLowerCase().replace(/[,\s%$€£¥₹]/g, '').replace(/^(chf|cad|aud|usd|eur|gbp|inr|jpy)/, '')
    if (f === 'months') {
      const mm = /^(\d+(?:\.\d+)?)(m|mo|mos|month|months)$/.exec(t)
      if (mm) return clamp(Math.round(Number(mm[1])), 1, 600)
      const yy = /^(\d+(?:\.\d+)?)(y|yr|yrs|year|years)?$/.exec(t)
      return yy ? clamp(Math.round(Number(yy[1]) * 12), 1, 600) : null
    }
    let mult = 1
    if (/k$/.test(t)) { mult = 1e3; t = t.slice(0, -1) } else if (/m$/.test(t)) { mult = 1e6; t = t.slice(0, -1) }
    const n = Number(t)
    if (!Number.isFinite(n) || t === '') return null
    if (f === 'rate') return clamp(n, 0, 50)
    return clamp(Math.round(n * mult * 100) / 100, 0, 1e9)
  }
  function setSlider(f) {
    const el = $(`[data-sl="${f}"]`)
    if (!el) return
    const t = toT(f, loan[f])
    el.querySelector('.fill').style.width = (t * 100) + '%'
    el.querySelector('.th').style.left = (t * 100) + '%'
    el.setAttribute('aria-valuenow', String(loan[f]))
    el.setAttribute('aria-valuetext', display(f))
  }
  function syncInputs() {
    for (const f of ['amount', 'rate', 'months', 'extra']) {
      const inp = $(`#ln-${f}`)
      if (inp && document.activeElement !== inp) inp.value = (f === 'amount' && isEmpty()) ? '' : display(f)
      if (f !== 'months') setSlider(f)
    }
    $('#ln-amount').placeholder = symbol() + '0'
    $$('.term button').forEach((b) => b.classList.toggle('on', Number(b.dataset.term) === loan.months))
    $('.t-emax').textContent = money(extraMax())
    $('.t-min').textContent = moneyC(1000)
    $('.t-max').textContent = moneyC(2000000)
    $('.stv').textContent = fmtMonY.format(ymDate(loan.start))
    $$('.qs .chip').forEach((b) => { const p = PRESETS[b.dataset.preset]; b.classList.toggle('on', loan.amount === p.amount && loan.rate === p.rate && loan.months === p.months) })
  }
  function edited() {
    if (example) { example = false; updBanner() }
    cleared = false
    persist()
  }
  function setField(f, v, opts = {}) {
    if (v === null || v === undefined) return
    if (loan[f] === v && !opts.force) return
    loan[f] = v
    edited()
    refresh(opts)
  }
  for (const f of ['amount', 'rate', 'months', 'extra']) {
    const inp = $(`#ln-${f}`)
    inp.addEventListener('focus', () => {
      inp.value = f === 'months' ? (loan.months % 12 ? `${loan.months}m` : String(loan.months / 12)) : (f === 'amount' && isEmpty()) ? '' : String(loan[f])
      try { inp.select() } catch {}
    })
    inp.addEventListener('input', () => { const v = parseIn(f, inp.value); if (v !== null) setField(f, v, { keepInput: f }) })
    inp.addEventListener('blur', () => { inp.value = (f === 'amount' && isEmpty()) ? '' : display(f); syncInputs() })
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur() })
  }
  $$('.sl').forEach((el) => {
    const f = el.dataset.sl
    let active = false, startX = 0, startY = 0, decided = false
    const at = (x) => { const b = el.getBoundingClientRect(); return (x - b.left) / b.width }
    el.addEventListener('pointerdown', (e) => {
      active = true; decided = e.pointerType === 'mouse'; startX = e.clientX; startY = e.clientY
      if (decided) { try { el.setPointerCapture(e.pointerId) } catch {}; el.classList.add('drag'); setField(f, fromT(f, at(e.clientX))) }
    })
    el.addEventListener('pointermove', (e) => {
      if (!active) return
      if (!decided) {
        const dx = Math.abs(e.clientX - startX), dy = Math.abs(e.clientY - startY)
        if (dy > 8 && dy > dx) { active = false; return }
        if (dx < 4) return
        decided = true; try { el.setPointerCapture(e.pointerId) } catch {}; el.classList.add('drag')
      }
      setField(f, fromT(f, at(e.clientX)))
    })
    const end = (e) => {
      if (active && !decided && e.type === 'pointerup') setField(f, fromT(f, at(e.clientX)))
      active = false; el.classList.remove('drag')
    }
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
    el.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
      if (!d) return
      e.preventDefault()
      setField(f, fromT(f, toT(f, loan[f]) + d * 0.01))
    })
  })

  // ───────────────────────── tweened hero ─────────────────────────
  const tw = { pmt: 0, pr: 0, in: 0, tot: 0 }
  let twFrom = { ...tw }, twTo = { ...tw }, twT0 = 0, raf = 0, snapT = 0
  function paintHero(v) {
    const d = cur === 'JPY' ? 0 : 2
    const s = money(v.pmt, d)
    const cut = d ? s.lastIndexOf('.') : -1
    $('.bd').textContent = cut > 0 ? s.slice(0, cut) : s
    $('.bc').textContent = cut > 0 ? s.slice(cut) : ''
    $('.s-pr').textContent = money(v.pr)
    $('.s-in').textContent = money(v.in)
    $('.s-tot').textContent = money(v.tot)
  }
  function frame(now) {
    raf = 0
    if (!alive || ctx.paused) return
    const k = clamp((now - twT0) / 520, 0, 1)
    const e = 1 - Math.pow(1 - k, 3)
    for (const key in tw) tw[key] = twFrom[key] + (twTo[key] - twFrom[key]) * e
    paintHero(tw)
    if (k < 1) raf = requestAnimationFrame(frame)
  }
  function tweenTo(target, instant) {
    twTo = target
    if (instant || reduced) { Object.assign(tw, target); paintHero(tw); return }
    twFrom = { ...tw }; twT0 = performance.now()
    if (!raf) raf = requestAnimationFrame(frame)
    unlater(snapT)
    snapT = later(() => { if (raf) { cancelAnimationFrame(raf); raf = 0 } Object.assign(tw, twTo); paintHero(tw) }, 650)
  }
  cleanups.push(() => { if (raf) cancelAnimationFrame(raf) })

  function updHero(instant) {
    app.classList.toggle('empty', isEmpty())
    if (isEmpty()) return
    tweenTo({ pmt: calc.pmt, pr: calc.P, in: calc.totI, tot: calc.tot }, instant)
    const ip = calc.tot > 0 ? calc.totI / calc.tot : 0
    const pp = 100 - ip * 100
    const gap = ip > 0.005 && pp > 0.5 ? 1.2 : 0
    $('.rp').setAttribute('stroke-dasharray', `${Math.max(0, pp - gap)} ${100 - Math.max(0, pp - gap)}`)
    $('.ri').setAttribute('stroke-dasharray', `${Math.max(0, ip * 100 - gap)} ${100 - Math.max(0, ip * 100 - gap)}`)
    $('.ri').setAttribute('stroke-dashoffset', String(-pp))
    $('.r-pct').textContent = nfPct.format(ip * 100) + '%'
    const end = ymDate(loan.start, calc.n - 1)
    $('.h-sub').innerHTML = `${calc.n} payments · paid off <b>${fmtMonY.format(end)}</b>`
    const chip = $('.save-chip')
    if (loan.extra > 0 && base.n > calc.n) {
      chip.hidden = false
      $('.sv-t').innerHTML = `+${money(loan.extra)}/mo pays it off <b>${durText(base.n - calc.n)} sooner</b> and saves <b>${money(base.totI - calc.totI)}</b> in interest`
    } else chip.hidden = true
    drawMini()
  }

  // ───────────────────────── charts ─────────────────────────
  const svgNS = 'http://www.w3.org/2000/svg'
  let scrubIdx = null, scrubT = 0, firstDraw = true
  let geo = { L: 42, pw: 300 } // plot area of the last draw, so scrubbing maps 1:1 to the axis
  function drawMini() {
    const svg = $('.mini')
    if (!app.classList.contains('compact') || isEmpty()) { svg.innerHTML = ''; return }
    const W = 300, H = 46, n = calc.n
    const pts = [[0, calc.P], ...calc.rows.map((r, k) => [k + 1, r.bal])]
    const step = Math.max(1, Math.floor(pts.length / 120))
    const path = pts.filter((_, k) => k % step === 0 || k === pts.length - 1).map(([m, b], k) => `${k ? 'L' : 'M'}${((m / n) * W).toFixed(1)},${(4 + (1 - b / calc.P) * (H - 8)).toFixed(1)}`).join('')
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
    svg.innerHTML = `<defs><linearGradient id="ln-mg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#ff9a52" stop-opacity=".35"/><stop offset="1" stop-color="#ff9a52" stop-opacity="0"/></linearGradient></defs><path d="${path}L${W},${H}L0,${H}Z" fill="url(#ln-mg)"/><path d="${path}" fill="none" stroke="#ff9a52" stroke-width="2" vector-effect="non-scaling-stroke"/>`
  }
  // A tight axis: a round step (1 / 2 / 2.5 / 5 × 10^k) giving 3–5 gridlines just above v,
  // so a $28K bar is not drawn under a $50K ceiling.
  function niceScale(v) {
    if (!(v > 0)) return { max: 1, step: 0.25 }
    const e = Math.pow(10, Math.floor(Math.log10(v / 5)))
    const step = [1, 2, 2.5, 5, 10, 20].map((f) => f * e).find((st) => Math.ceil(v / st - 1e-9) <= 5)
    return { max: Math.max(1, Math.ceil(v / step - 1e-9)) * step, step }
  }
  // Left gutter wide enough for the longest axis label ("$37.5K", "CHF 1.5M").
  const gutter = (labels) => Math.max(34, Math.ceil(Math.max(...labels.map((s) => s.length)) * 6.4) + 10)
  function drawChart() {
    const svg = $('.chart')
    const box = $('.chartbox')
    const W = Math.max(200, Math.round(box.clientWidth || 340)), H = 200
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
    if (isEmpty()) {
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" class="g-lbl" style="font-size:13px">Your amortization curve appears here</text>`
      $('.legend').innerHTML = ''
      $('.readout').innerHTML = ''
      return
    }
    const R = 6, T = 10, B = 22
    const sc = niceScale(chartMode === 'bal' ? Math.max(calc.P, calc.totI, base.totI) : Math.max(...calc.years.map((y) => y.pr + y.i)))
    const ymax = sc.max
    const ticks = []
    for (let v = 0; v <= ymax + sc.step / 2; v += sc.step) ticks.push([v, moneyC(v)])
    const L = gutter(ticks.map((t) => t[1]))
    const pw = W - L - R, ph = H - T - B
    geo = { L, pw }
    const Y = (v) => T + (1 - v / ymax) * ph
    let g = ''
    for (const [v, s] of ticks) {
      const y = Y(v).toFixed(1)
      g += `<line class="g-grid" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text class="g-lbl" x="${L - 7}" y="${(+y + 3.5).toFixed(1)}" text-anchor="end">${esc(s)}</text>`
    }
    const xl = (x) => clamp(x, L + 14, W - R - 15)
    const anim = firstDraw && !reduced ? ' draw' : ''
    if (chartMode === 'bal') {
      const n = base.n
      const X = (m) => L + (m / n) * pw
      const yrs = Math.ceil(n / 12)
      const every = yrs > 24 ? 10 : yrs > 12 ? 5 : yrs > 5 ? 2 : 1
      const d0 = ymDate(loan.start)
      for (let m = 0; m <= n; m++) {
        const d = ymDate(loan.start, m)
        if (d.getMonth() !== 0 || (d.getFullYear() % every)) continue
        const x = X(m)
        if (x < L + 16 || x > W - R - 16) continue
        g += `<line class="g-grid" x1="${x}" x2="${x}" y1="${H - B}" y2="${H - B + 4}"/><text class="g-lbl" x="${x}" y="${H - 6}" text-anchor="middle">${d.getFullYear()}</text>`
      }
      if (n < 13) g += `<text class="g-lbl" x="${L}" y="${H - 6}">${esc(fmtMon.format(d0))}</text>`
      const line = (rows, key, P) => {
        const pts = [[0, key === 'bal' ? P : 0], ...rows.map((r) => [r.m, r[key]])]
        return pts.map(([m, v], k) => `${k ? 'L' : 'M'}${X(m).toFixed(1)},${Y(v).toFixed(1)}`).join('')
      }
      const bal = line(calc.rows, 'bal', calc.P)
      const ti = line(calc.rows, 'ti', calc.P)
      g = `<defs><linearGradient id="ln-grad" x1="0" x2="0" y1="0" y2="1"><stop offset="0" class="g-s0"/><stop offset="1" class="g-s1"/></linearGradient></defs>` + g
      if (base !== calc) g += `<path class="g-base" d="${line(base.rows, 'bal', base.P)}"/>`
      g += `<path class="g-area" d="${bal}L${X(calc.n).toFixed(1)},${Y(0)}L${X(0)},${Y(0)}Z"/>`
      g += `<path class="g-bal${anim}" d="${bal}"/><path class="g-int${anim}" d="${ti}"/>`
      if (calc.cross) {
        const r = calc.rows[calc.cross - 1]
        g += `<circle class="g-cross" cx="${X(r.m)}" cy="${Y(r.bal)}" r="4.5"/>`
      }
      if (scrubIdx !== null) {
        const m = clamp(scrubIdx, 0, calc.n)
        const r = m ? calc.rows[m - 1] : { bal: calc.P, ti: 0 }
        const x = X(m)
        g += `<line class="g-cur" x1="${x}" x2="${x}" y1="${T}" y2="${H - B}"/><circle class="g-dot" cx="${x}" cy="${Y(r.bal)}" r="5.5" style="fill:var(--cu)"/><circle class="g-dot" cx="${x}" cy="${Y(r.ti)}" r="5" style="fill:var(--ink)"/>`
      }
      $('.legend').innerHTML = `<span><i style="background:var(--cu)"></i>Balance left</span><span><i style="background:var(--ink)"></i>Interest paid so far</span>${base !== calc ? '<span><i class="dash"></i>Without extra</span>' : ''}`
    } else {
      const ys = calc.years
      const slot = pw / ys.length
      const bw = Math.max(2, Math.min(26, slot * 0.68))
      const every = ys.length > 32 ? 10 : ys.length > 12 ? 5 : ys.length > 6 ? 2 : 1
      ys.forEach((y, k) => {
        const cx = L + slot * (k + 0.5), x = cx - bw / 2
        const dim = scrubIdx !== null && scrubIdx !== k ? ' g-dim' : ''
        const yp = Y(y.pr), yi = Y(y.pr + y.i)
        const rr = Math.min(3, bw / 3)
        g += `<rect class="g-bp${dim}" x="${x.toFixed(1)}" y="${yp.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, Y(0) - yp).toFixed(1)}" rx="${rr}"/>`
        if (y.i > 0) g += `<rect class="g-bi${dim}" x="${x.toFixed(1)}" y="${yi.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, yp - yi - 1).toFixed(1)}" rx="${rr}"/>`
        if (k === 0 || k === ys.length - 1 || (y.y % every === 0 && k > 1 && k < ys.length - 2)) g += `<text class="g-lbl" x="${xl(cx).toFixed(1)}" y="${H - 6}" text-anchor="middle">${ys.length > 10 && k && k < ys.length - 1 ? "'" + String(y.y).slice(2) : y.y}</text>`
      })
      $('.legend').innerHTML = `<span><i class="sq" style="background:var(--ink)"></i>Principal</span><span><i class="sq" style="background:var(--cu)"></i>Interest</span>`
    }
    svg.innerHTML = g
    firstDraw = false
    updReadout()
  }
  function updReadout() {
    const el = $('.readout')
    if (isEmpty()) { el.innerHTML = ''; return }
    if (scrubIdx !== null) {
      if (chartMode === 'bal') {
        const m = clamp(scrubIdx, 0, calc.n)
        const r = m ? calc.rows[m - 1] : { bal: calc.P, ti: 0 }
        const d = ymDate(loan.start, Math.max(0, m - 1))
        el.innerHTML = `<span class="k">${m ? `${esc(fmtMonY.format(d))} · payment ${m}` : 'Today'}</span>Balance <b>${money(r.bal)}</b> · interest so far <b>${money(r.ti)}</b>`
      } else {
        const y = calc.years[clamp(scrubIdx, 0, calc.years.length - 1)]
        el.innerHTML = `<span class="k">${y.y} · ${y.rows.length} payment${y.rows.length === 1 ? '' : 's'}</span>Principal <b>${money(y.pr)}</b> · interest <b>${money(y.i)}</b> · left <b>${money(y.bal)}</b>`
      }
      return
    }
    if (!loan.rate) { el.innerHTML = '<span class="k">Zero interest</span>Every payment goes straight to the principal.'; return }
    const first = calc.rows[0]
    if (chartMode === 'bal' && calc.cross) {
      const d = ymDate(loan.start, calc.cross - 1)
      el.innerHTML = `<span class="k">Tipping point</span>Your payment goes mostly to principal from <b>${esc(fmtMonY.format(d))}</b>, payment ${calc.cross} of ${calc.n}.`
    } else if (first) {
      el.innerHTML = `<span class="k">First payment</span><b>${money(first.pr, 2)}</b> to principal, <b>${money(first.i, 2)}</b> to interest. Drag across the chart to explore.`
    }
  }
  const chartbox = $('.chartbox')
  {
    let active = false, decided = false, sx = 0, sy = 0
    const pick = (x) => {
      const b = chartbox.getBoundingClientRect()
      const t = clamp((x - b.left - geo.L) / geo.pw, 0, 1)
      const idx = chartMode === 'bal' ? Math.round(t * base.n) : Math.min(calc.years.length - 1, Math.floor(t * calc.years.length))
      const next = chartMode === 'bal' ? Math.min(idx, calc.n) : idx
      if (next !== scrubIdx) { scrubIdx = next; drawChart() }
    }
    chartbox.addEventListener('pointerdown', (e) => {
      if (isEmpty()) return
      active = true; decided = e.pointerType === 'mouse'; sx = e.clientX; sy = e.clientY
      unlater(scrubT)
      if (decided) { try { chartbox.setPointerCapture(e.pointerId) } catch {}; pick(e.clientX) }
    })
    chartbox.addEventListener('pointermove', (e) => {
      if (!active) return
      if (!decided) {
        const dx = Math.abs(e.clientX - sx), dy = Math.abs(e.clientY - sy)
        if (dy > 8 && dy > dx) { active = false; return }
        if (dx < 4) return
        decided = true; try { chartbox.setPointerCapture(e.pointerId) } catch {}
      }
      pick(e.clientX)
    })
    const end = (e) => {
      if (active && !decided && e.type === 'pointerup') pick(e.clientX)
      active = false
      unlater(scrubT)
      scrubT = later(() => { scrubIdx = null; drawChart() }, 2600)
    }
    chartbox.addEventListener('pointerup', end)
    chartbox.addEventListener('pointercancel', end)
  }
  function updSeg() { $$('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.chart === chartMode)) }

  // ───────────────────────── schedule table ─────────────────────────
  function updTable() {
    const tb = $('.tb')
    if (isEmpty()) { tb.innerHTML = '<div class="sc-empty">Year-by-year principal, interest and balance will show here.</div>'; $('.tb-sub').textContent = ''; return }
    const ys = calc.years
    $('.tb-sub').textContent = `${ys.length} calendar year${ys.length === 1 ? '' : 's'}`
    const lim = allYears || ys.length <= 12 ? ys.length : 10
    let h = '<div class="th-row"><span>Year</span><span>Principal</span><span>Interest</span><span>Balance</span></div>'
    ys.slice(0, lim).forEach((y) => {
      const open = openYears.has(y.y)
      const share = y.pr + y.i > 0 ? (y.pr / (y.pr + y.i)) * 100 : 100
      h += `<button class="yr${open ? ' open' : ''}" data-yr="${y.y}" aria-expanded="${open}"><span class="y">${y.y}${y.rows.length < 12 ? `<small>${y.rows.length} mo</small>` : ''}${ic(I.chev)}</span><span class="pr">${money(y.pr)}</span><span class="in">${money(y.i)}</span><span>${money(y.bal)}</span><i class="bar"><i style="width:${share.toFixed(1)}%"></i></i></button>`
      h += `<div class="mos${open ? ' open' : ''}">${open ? y.rows.map((r) => `<div class="mo"><span>${esc(fmtMon.format(r.d))}</span><span>${money(r.pr)}</span><span>${money(r.i)}</span><span>${money(r.bal)}</span></div>`).join('') : ''}</div>`
    })
    if (lim < ys.length) h += `<button class="more" data-act="all-years">Show all ${ys.length} years</button>`
    else if (allYears && ys.length > 12) h += '<button class="more" data-act="all-years">Show fewer</button>'
    h += `<div class="tot"><span>Total</span><span style="color:var(--ink)">${money(calc.P)}</span><span style="color:var(--cu)">${money(calc.totI)}</span><span>${money(calc.tot)}</span></div>`
    tb.innerHTML = h
  }

  // ───────────────────────── compare (ctx.store) ─────────────────────────
  let saved = null // null = loading, false = error
  let storeErr = ''
  const sampleLoans = () => {
    const s = ymNow()
    return [
      { name: '15-year option', kind: 'home', amount: 350000, rate: 5.875, months: 180, extra: 0, start: s, sample: true },
      { name: '30 years + $300 extra', kind: 'home', amount: 350000, rate: 6.5, months: 360, extra: 300, start: s, sample: true }
    ]
  }
  async function loadSaved() {
    saved = null; updCompare()
    try {
      const list = await ctx.store.list()
      if (!alive) return
      const rows = Array.isArray(list) ? list : []
      const hasMeta = rows.some((r) => r && r.key === 'meta')
      let loans = rows.filter((r) => r && typeof r.key === 'string' && r.key.startsWith('loan:') && r.value && typeof r.value === 'object')
        .map((r) => ({ id: r.key.slice(5), ...sanitize(r.value), name: String(r.value.name || 'Saved loan').slice(0, 40), sample: !!r.value.sample, at: Number(r.value.at) || r.updatedAt || 0 }))
      if (!hasMeta && !loans.length && !cleared) {
        const now = Date.now()
        const add = sampleLoans().map((l, k) => ({ ...l, id: 'ex' + (k + 1), at: now - k * 1000 }))
        loans = add
        Promise.all([...add.map((l) => ctx.store.put('loan:' + l.id, { ...strip(l) })), ctx.store.put('meta', { seeded: true })]).catch(() => {})
      } else if (!hasMeta) ctx.store.put('meta', { seeded: true }).catch(() => {})
      loans.sort((a, b) => b.at - a.at)
      saved = loans
    } catch (e) {
      if (!alive) return
      saved = false; storeErr = (e && e.message) || 'Could not reach your saved loans.'
    }
    updCompare()
  }
  const strip = (l) => ({ name: l.name, kind: l.kind, amount: l.amount, rate: l.rate, months: l.months, extra: l.extra, start: l.start, at: l.at || Date.now(), ...(l.sample ? { sample: true } : {}) })
  const kindIcon = (k) => (PRESETS[k] ? PRESETS[k].icon : I.wallet)
  function updCompare() {
    const wrap = $('.sc-wrap')
    $('[data-act=clear-samples]').hidden = !(Array.isArray(saved) && saved.some((s) => s.sample))
    if (saved === null) { wrap.innerHTML = '<div class="sc-list"><div class="sk"></div><div class="sk"></div></div>'; return }
    if (saved === false) { wrap.innerHTML = `<div class="err"><span>Couldn’t load saved loans. ${esc(storeErr)}</span><button data-act="retry">Retry</button></div>`; return }
    if (!saved.length) { wrap.innerHTML = '<div class="sc-empty">Save a loan to compare offers, terms or an extra payment against what you see above.</div>'; return }
    wrap.innerHTML = `<div class="sc-list">${saved.map((s) => {
      const a = amortize(s.amount, s.rate, s.months, s.extra, s.start)
      let delta = ''
      if (!isEmpty() && s.amount > 0) {
        const di = a.totI - calc.totI
        const cls = Math.abs(di) < 1 ? 'eq' : di > 0 ? 'up' : 'dn'
        delta = `<span class="${cls}">${Math.abs(di) < 1 ? 'Same interest as above' : `${money(Math.abs(di))} ${di > 0 ? 'more' : 'less'} interest`}</span>`
      }
      const tag = s.sample ? '<em>Example</em>' : ''
      return `<button class="sc" data-load="${esc(s.id)}"><span class="scm"><span class="scn"><span class="nm">${esc(s.name)}</span><span class="pay">${money(a.pmt + s.extra)}<small>/mo</small></span></span><span class="scd"><span class="sci">${ic(kindIcon(s.kind))}</span>${moneyC(s.amount)} · ${nfRate.format(s.rate)}% · ${termText(s.months, true)}${s.extra ? ` · +${moneyC(s.extra)} extra` : ''}</span>${tag || delta ? `<span class="scx">${tag}${delta}</span>` : ''}</span><span class="iconbtn" role="button" aria-label="Delete ${esc(s.name)}" data-del="${esc(s.id)}">${ic(I.x)}</span></button>`
    }).join('')}</div>`
  }

  // ───────────────────────── sheet & toast ─────────────────────────
  let layer = null
  function closeSheet(now) {
    const L = layer
    if (!L) return
    layer = null
    if (now) { L.remove(); return }
    L.classList.remove('on')
    later(() => L.remove(), 330)
  }
  function openSheet(title, body, onReady) {
    closeSheet(true)
    const L = document.createElement('div')
    L.className = 'layer'
    L.innerHTML = `<div class="scrim" data-x></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grip"><i></i></div><div class="sh-hd"><h3>${esc(title)}</h3><button class="iconbtn" data-x aria-label="Close">${ic(I.x)}</button></div><div class="sh-bd">${body}</div></div>`
    app.appendChild(L)
    layer = L
    void L.offsetHeight
    L.classList.add('on')
    L.addEventListener('click', (e) => { if (e.target.closest('[data-x]')) closeSheet() })
    const sh = L.querySelector('.sheet')
    let y0 = null, dy = 0
    const down = (e) => { if (e.target.closest('button')) return; y0 = e.clientY; dy = 0; sh.style.transition = 'none'; try { e.currentTarget.setPointerCapture(e.pointerId) } catch {} }
    const move = (e) => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); sh.style.transform = `translateY(${dy}px)` }
    const up = () => { if (y0 === null) return; y0 = null; sh.style.transition = ''; sh.style.transform = ''; if (dy > 80) closeSheet() }
    for (const h of [L.querySelector('.grip'), L.querySelector('.sh-hd')]) { h.addEventListener('pointerdown', down); h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up) }
    if (onReady) onReady(L)
  }
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    const t = $('.toast')
    t.querySelector('span').textContent = msg
    undoFn = undo || null
    t.classList.toggle('noact', !undo)
    t.classList.add('on')
    unlater(toastT)
    toastT = later(() => { t.classList.remove('on'); undoFn = null }, undo ? 4200 : 2200)
  }

  function saveSheet() {
    const sug = example ? 'Starter home loan' : loan.name && loan.name !== 'My loan' ? `${loan.name} · ${nfRate.format(loan.rate)}%` : `${money(loan.amount)} at ${nfRate.format(loan.rate)}%`
    openSheet('Save this loan', `<input class="sh-in" id="ln-name" maxlength="40" enterkeyhint="done" autocomplete="off" value="${esc(sug)}" aria-label="Name"><p class="sh-note">${money(loan.amount)} · ${nfRate.format(loan.rate)}% · ${termText(loan.months)}${loan.extra ? ` · +${money(loan.extra)}/mo extra` : ''}</p><button class="cta" data-act="do-save">${ic(I.save)}Save</button>`, (L) => {
      const inp = L.querySelector('#ln-name')
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSave() })
    })
  }
  async function doSave() {
    const name = (layer?.querySelector('#ln-name')?.value || '').trim() || 'Saved loan'
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const rec = { ...strip({ ...loan, name, at: Date.now() }) }
    closeSheet()
    try {
      const ok = await ctx.store.put('loan:' + id, rec)
      if (ok === false) throw new Error('not saved')
      if (Array.isArray(saved)) saved.unshift({ id, ...rec })
      updCompare()
      toast('Saved to Compare')
      const card = $('.cmp-card')
      card.classList.remove('pop'); void card.offsetWidth; card.classList.add('pop')
    } catch { toast('Couldn’t save. Try again.') }
  }
  async function delSaved(id) {
    if (!Array.isArray(saved)) return
    const k = saved.findIndex((s) => s.id === id)
    if (k < 0) return
    const [rec] = saved.splice(k, 1)
    updCompare()
    try { await ctx.store.delete('loan:' + id) } catch { saved.splice(k, 0, rec); updCompare(); toast('Couldn’t delete. Try again.'); return }
    toast(`Deleted “${rec.name}”`, async () => {
      try { await ctx.store.put('loan:' + id, strip(rec)); saved.splice(Math.min(k, saved.length), 0, rec); updCompare() } catch { toast('Couldn’t restore.') }
    })
  }
  async function clearSamples() {
    if (!Array.isArray(saved)) return []
    const ex = saved.filter((s) => s.sample)
    saved = saved.filter((s) => !s.sample)
    updCompare()
    await Promise.all(ex.map((s) => ctx.store.delete('loan:' + s.id).catch(() => {})))
    return ex
  }
  async function restoreSamples(ex) {
    if (!ex.length || !Array.isArray(saved)) return
    await Promise.all(ex.map((s) => ctx.store.put('loan:' + s.id, strip(s)).catch(() => {})))
    if (!alive || !Array.isArray(saved)) return
    saved = [...saved.filter((s) => !ex.some((e) => e.id === s.id)), ...ex].sort((a, b) => b.at - a.at)
    updCompare()
  }
  function loadLoan(id) {
    const s = Array.isArray(saved) && saved.find((x) => x.id === id)
    if (!s) return
    const prev = { ...loan }, prevEx = example
    loan = sanitize(s)
    loan.name = s.name
    edited()
    refresh({ scrollTop: true })
    toast(`Loaded “${s.name}”`, () => { loan = prev; example = prevEx; updBanner(); persist(); refresh({}) })
  }
  function curSheet() {
    openSheet('Currency', CURS.map(([c, n]) => `<button class="cur-row${c === cur ? ' on' : ''}" data-cur="${c}"><b>${c}</b><span>${n}</span>${c === cur ? ic('<path d="M5 12.5l4.5 4.5L19 7.5"/>') : ''}</button>`).join('') + '<p class="sh-note">Changes the symbol and formatting only. Amounts are not converted.</p>')
  }

  // ───────────────────────── actions ─────────────────────────
  function updBanner() { $('.bn').hidden = !example }
  function applyPreset(k, isExample) {
    const prev = { ...loan }
    loan = fromPreset(k)
    loan.start = prev.start
    if (isExample) { example = true; cleared = false; updBanner(); persist() } else edited()
    openYears.clear()
    refresh({})
  }
  app.addEventListener('click', (e) => {
    const t = e.target
    const del = t.closest('[data-del]')
    if (del) { e.stopPropagation(); delSaved(del.dataset.del); return }
    const ld = t.closest('[data-load]'); if (ld) { loadLoan(ld.dataset.load); return }
    const pr = t.closest('[data-preset]'); if (pr) { applyPreset(pr.dataset.preset, false); return }
    const tm = t.closest('[data-term]'); if (tm) { setField('months', Number(tm.dataset.term)); return }
    const ch = t.closest('[data-chart]'); if (ch) { chartMode = ch.dataset.chart; scrubIdx = null; firstDraw = true; updSeg(); drawChart(); persist(); return }
    const yr = t.closest('[data-yr]')
    if (yr) { const y = Number(yr.dataset.yr); if (openYears.has(y)) openYears.delete(y); else openYears.add(y); updTable(); return }
    const cr = t.closest('[data-cur]')
    if (cr) { cur = cr.dataset.cur; $('.cur-code').textContent = cur; closeSheet(); persist(); refresh({ instant: true }); updCompare(); return }
    const a = t.closest('[data-act]')
    if (!a) return
    const act = a.dataset.act
    if (act === 'clear-ex') {
      const prev = { ...loan }
      example = false; cleared = true
      loan = { ...loan, amount: 0, extra: 0, name: 'My loan', kind: 'other' }
      updBanner(); persist(); refresh({})
      const gone = clearSamples()
      toast('Examples cleared', () => { loan = prev; example = true; cleared = false; updBanner(); persist(); refresh({}); gone.then(restoreSamples) })
    } else if (act === 'example') applyPreset('home', true)
    else if (act === 'm-' || act === 'm+') { loan.start = (() => { const d = ymDate(loan.start, act === 'm+' ? 1 : -1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` })(); edited(); refresh({}) }
    else if (act === 'all-years') { allYears = !allYears; persist(); updTable() }
    else if (act === 'save') { if (isEmpty()) { toast('Enter a loan amount first'); $('#ln-amount').focus(); return } saveSheet() }
    else if (act === 'do-save') doSave()
    else if (act === 'clear-samples') { const gone = clearSamples(); toast('Examples removed', () => gone.then(restoreSamples)) }
    else if (act === 'retry') loadSaved()
    else if (act === 'cur') curSheet()
    else if (act === 'undo') { const f = undoFn; undoFn = null; $('.toast').classList.remove('on'); if (f) f() }
  })

  // ───────────────────────── refresh & lifecycle ─────────────────────────
  let cmpT = 0
  function refresh(opts = {}) {
    compute()
    syncInputs()
    updHero(opts.instant)
    drawChart()
    updTable()
    unlater(cmpT)
    cmpT = later(updCompare, 120)
    if (opts.scrollTop) { try { $('.scroll').scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }) } catch {} }
  }

  let compact = false
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const h = root.clientHeight || app.clientHeight
    const c = h > 0 && h < 460
    if (c !== compact) { compact = c; app.classList.toggle('compact', c); drawMini() }
    app.classList.toggle('narrow', (app.clientWidth || 390) < 380)
    drawChart()
  }) : null
  if (ro) { ro.observe(root); cleanups.push(() => ro.disconnect()) }
  compact = (root.clientHeight || 900) < 460
  app.classList.toggle('compact', compact)
  app.classList.toggle('narrow', (app.clientWidth || 390) < 380)

  const offTheme = ctx.onThemeChange?.(() => { applyVars(); drawChart(); drawMini() })
  if (typeof offTheme === 'function') cleanups.push(offTheme)
  const offPause = ctx.onPause?.(() => { if (raf) { cancelAnimationFrame(raf); raf = 0 } Object.assign(tw, twTo); paintHero(tw) })
  if (typeof offPause === 'function') cleanups.push(offPause)
  const offResume = ctx.onResume?.(() => { paintHero(tw) })
  if (typeof offResume === 'function') cleanups.push(offResume)

  $('.cur-code').textContent = cur
  updBanner(); updSeg()
  compute()
  paintHero({ pmt: 0, pr: 0, in: 0, tot: 0 })
  refresh({})
  if (example) persist()
  await loadSaved()
}
