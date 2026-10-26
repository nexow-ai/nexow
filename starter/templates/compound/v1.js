// nexow:mobile-ready
// Compound Interest — watch money snowball. The curve is the hero: a full-bleed stacked chart
// of what you put in (cyan) against what the growth adds on top (magenta), with the "snowball
// point" where growth overtakes your own deposits. Drag a ruler to set the horizon in years,
// tune the starting amount, monthly deposit and yearly return, pick the compounding, and flip to
// "today's money" to take inflation out. A "What if…" card prices the classic levers (start
// sooner, add a little more, earn 1% more, wait five years) and applies them in one tap.
// Save plans and pin one to draw as a dashed line against the plan on screen.
//
// MATH: deposits at the end of every month. The yearly rate r compounded n times a year gives
//   an effective monthly rate i = (1 + r/n)^(n/12) − 1, so balance(m) = balance(m−1)·(1+i) + d.
//   Today's money = balance / (1 + inflation)^(m/12).
//
// STORAGE (ctx.store — one key per saved plan, merge-friendly across devices)
//   plan:<id> -> { name, start, monthly, rate, years, freq, infl, at, sample?: true }
//   meta      -> { seeded: true }   the two example plans are only ever added once
// ctx.state: plan (on screen), example, cur, real, ghost (pinned saved id), allYears.
// No network: everything is calculated on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('ciw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  let alive = true
  ctx.onCleanup(() => { alive = false; cleanups.forEach((f) => { try { f() } catch {} }) })
  const timers = new Set()
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (alive) fn() }, ms); timers.add(id); return id }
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
  const rgba = (h, a) => { const c = hexRgb(h) || [128, 128, 128]; return `rgba(${c[0]},${c[1]},${c[2]},${a})` }
  let dark = false
  const P = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: lagoon cyan for your own money, orchid magenta for the growth on top of it.
    P.cy = dark ? '#2fd3ec' : '#0a8fb0'
    P.mg = dark ? '#ec7cff' : '#b5179e'
    P.bg = dark ? mix(bg0, '#060a17', 0.65) : mix(bg0, '#f1f4fa', 0.92)
    P.sf = dark ? mix(P.bg, '#ffffff', 0.05) : '#ffffff'
    P.tx = tx
    P.mu = mix(tx, P.bg, 0.47)
    P.grid = dark ? mix(P.bg, tx, 0.11) : mix('#ffffff', '#1b2440', 0.08)
    P.good = dark ? '#5fe0a8' : '#0f8a5a'
    P.bad = dark ? '#ff8a8a' : '#c2364a'
    const v = {
      '--bg': P.bg, '--sf': P.sf, '--tx': tx, '--mu': P.mu, '--grid': P.grid,
      '--sf2': dark ? mix(P.bg, '#ffffff', 0.09) : mix('#ffffff', '#dfe6f3', 0.6),
      '--hair': dark ? mix(P.bg, tx, 0.13) : mix('#ffffff', '#1b2440', 0.09),
      '--cy': P.cy, '--mg': P.mg, '--good': P.good, '--bad': P.bad,
      '--cy-soft': dark ? mix(P.bg, P.cy, 0.18) : mix('#ffffff', P.cy, 0.1),
      '--mg-soft': dark ? mix(P.bg, P.mg, 0.18) : mix('#ffffff', P.mg, 0.09),
      '--grad': `linear-gradient(100deg, ${P.cy} 0%, ${mix(P.cy, P.mg, 0.55)} 45%, ${P.mg} 100%)`,
      '--shadow': dark ? 'none' : '0 1px 2px rgba(20,30,60,.05), 0 10px 28px rgba(20,30,60,.07)',
      '--border': dark ? `1px solid ${mix(P.bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(16,22,44,.32)',
      '--toast': dark ? '#1c2440' : '#141b33'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = P.bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const CURS = [['USD', 'US dollar', 1], ['EUR', 'Euro', 1], ['GBP', 'British pound', 1], ['CAD', 'Canadian dollar', 1], ['AUD', 'Australian dollar', 1], ['CHF', 'Swiss franc', 1], ['JPY', 'Japanese yen', 100], ['INR', 'Indian rupee', 50]]
  const S0 = (ctx.state && typeof ctx.state === 'object') ? ctx.state : {}
  let cur = CURS.some((c) => c[0] === S0.cur) ? S0.cur : 'USD'
  const factor = () => (CURS.find((c) => c[0] === cur) || CURS[0])[2]
  const fmtCache = new Map()
  const nf = (compact) => {
    const k = cur + (compact ? 'c' : '')
    if (!fmtCache.has(k)) {
      fmtCache.set(k, new Intl.NumberFormat(LOC, compact
        ? { style: 'currency', currency: cur, notation: 'compact', maximumFractionDigits: 1 }
        : { style: 'currency', currency: cur, minimumFractionDigits: 0, maximumFractionDigits: 0 }))
    }
    return fmtCache.get(k)
  }
  const money = (v) => nf(false).format(Math.round(v) || 0)
  const moneyC = (v) => Math.abs(v) < 10000 ? money(v) : nf(true).format(v)
  const axisNf = new Map()
  const moneyAxis = (v) => { if (!axisNf.has(cur)) axisNf.set(cur, new Intl.NumberFormat(LOC, { style: 'currency', currency: cur, notation: 'compact', maximumFractionDigits: 2 })); return v < 10000 ? money(v) : axisNf.get(cur).format(v) }
  const nfPct = new Intl.NumberFormat(LOC, { maximumFractionDigits: 2 })
  const nfX = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1, minimumFractionDigits: 1 })
  const symbol = () => { try { return nf(false).formatToParts(0).find((p) => p.type === 'currency')?.value || '$' } catch { return '$' } }
  const parseAmt = (s) => {
    const t = String(s || '').toLowerCase().replace(/[^0-9.,kmb-]/g, '').replace(/,/g, '')
    const m = /^(-?\d*\.?\d+)([kmb]?)$/.exec(t)
    if (!m) return NaN
    return Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2]] || 1)
  }
  const yr = (n) => `${n} year${n === 1 ? '' : 's'}`
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    save: '<path d="M6.5 4h11v16l-5.5-4-5.5 4z"/>',
    pin: '<path d="M4 17l5-5 4 4 7-8"/><path d="M15 8h5v5"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    minus: '<path d="M6 12h12"/>',
    plus: '<path d="M12 6v12M6 12h12"/>',
    chev: '<path d="M8 10l4 4 4-4"/>',
    spark: '<path d="M12 3.5l1.9 5.6 5.6 1.9-5.6 1.9L12 18.5l-1.9-5.6L4.5 11l5.6-1.9z"/>'
  }

  // ───────────────────────── model ─────────────────────────
  const FREQS = [[365, 'Daily'], [12, 'Monthly'], [4, 'Quarterly'], [1, 'Yearly']]
  const num = (v, a, b, d) => { const n = Number(v); return Number.isFinite(n) ? clamp(n, a, b) : d }
  const sanitize = (p) => {
    if (!p || typeof p !== 'object') return null
    return {
      name: String(p.name || 'My plan').slice(0, 40),
      start: num(p.start, 0, 1e10, 0),
      monthly: num(p.monthly, 0, 1e8, 0),
      rate: num(p.rate, -10, 40, 7),
      years: Math.round(num(p.years, 1, 60, 30)),
      freq: FREQS.some((f) => f[0] === Number(p.freq)) ? Number(p.freq) : 12,
      infl: num(p.infl, 0, 20, 2.5)
    }
  }
  const SCEN = [
    { k: 'retire', name: 'Retire rich', sub: 'from 25, $400/mo', p: { start: 5000, monthly: 400, rate: 7, years: 40 } },
    { k: 'college', name: 'College fund', sub: 'newborn, 18 yrs', p: { start: 2000, monthly: 250, rate: 6, years: 18 } },
    { k: 'coffee', name: 'Coffee habit', sub: '$5 a day, invested', p: { start: 0, monthly: 150, rate: 7, years: 30 } },
    { k: 'lump', name: 'One lump sum', sub: 'invest once, wait', p: { start: 25000, monthly: 0, rate: 7, years: 25 } },
    { k: 'cash', name: 'Savings account', sub: '4% high-yield', p: { start: 10000, monthly: 300, rate: 4, years: 10 } }
  ]
  const fromScen = (s) => {
    const f = factor()
    return { name: s.name, start: s.p.start * f, monthly: s.p.monthly * f, rate: s.p.rate, years: s.p.years, freq: 12, infl: 2.5 }
  }
  let plan = sanitize(S0.plan)
  let example = !!S0.example
  if (!plan) { plan = { ...fromScen(SCEN[0]), name: 'Retire rich' }; example = !S0.cleared }
  let real = !!S0.real
  let ghostId = typeof S0.ghost === 'string' ? S0.ghost : null
  let allYears = !!S0.allYears
  let saved = [] // { id, ...plan, at, sample }
  let storeState = 'loading' // loading | ok | error

  function sim(p) {
    const mr = p.rate / 100, n = p.freq
    const im = Math.pow(1 + mr / n, n / 12) - 1
    const M = p.years * 12
    const bal = new Float64Array(M + 1), con = new Float64Array(M + 1)
    let b = p.start, c = p.start
    bal[0] = b; con[0] = c
    let snow = -1
    for (let m = 1; m <= M; m++) {
      b = b * (1 + im) + p.monthly
      c += p.monthly
      if (b < 0) b = 0
      bal[m] = b; con[m] = c
      if (snow < 0 && b - c > c && c > 0) snow = m
    }
    return { bal, con, M, snow, im }
  }
  const finalOf = (p) => { const s = sim(p); return s.bal[s.M] }
  const deflate = (v, m) => v / Math.pow(1 + plan.infl / 100, m / 12)
  const isEmpty = () => !(plan.start > 0 || plan.monthly > 0)
  let calc = sim(plan)

  let persistT = 0
  function persist() {
    clearTimeout(persistT)
    persistT = later(() => { try { ctx.setState({ plan, example, cur, real, ghost: ghostId, allYears, cleared: !example }) } catch {} }, 250)
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'ci-app'
  const FIELDS = {
    start: { label: 'Starting amount', hint: 'What you invest today', max: 1e6, curve: 2.6 },
    monthly: { label: 'Monthly deposit', hint: 'Added every month', max: 1e4, curve: 2.4 },
    rate: { label: 'Yearly return', hint: '', max: 15, curve: 1 }
  }
  const fieldHtml = (f) => `
<div class="fld" data-f="${f}">
  <div class="fl"><div class="flt"><label for="ci-${f}">${FIELDS[f].label}</label><small>${FIELDS[f].hint}</small></div><input id="ci-${f}" class="fv" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" spellcheck="false"></div>
  <input class="rg" data-rg="${f}" type="range" min="0" max="1000" step="1" aria-label="${FIELDS[f].label}">
  ${f === 'rate' ? `<div class="rchips">${[[4, 'Savings'], [5, 'Bonds'], [7, 'Stocks'], [10, 'Bold']].map(([r, l]) => `<button data-rate="${r}"><b>${r}%</b><span>${l}</span></button>`).join('')}</div>` : ''}
</div>`
  app.innerHTML = `
<style>
#root.ciw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.ciw>#ci-app{overflow:hidden!important;min-height:0}
#ci-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
#ci-app input[type=text]{-webkit-user-select:text;user-select:text}
#ci-app *{box-sizing:border-box}
#root #ci-app [hidden]{display:none!important}
#ci-app button,#root #ci-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s,background .2s,color .2s,opacity .2s;touch-action:manipulation}
#root #ci-app svg,#root #ci-app canvas{max-height:none!important;max-width:none!important}
#root #ci-app :is(h1,h2,h3,p,label,li){overflow-wrap:normal}
#root #ci-app :is(.chip,.seg button,.cta,.iconbtn,.pill,.wi,.sc,.rchips button,.rstep,.pl-main,.more,.bn button,.cur-row,.tgl):active{transform:scale(.965)}
#ci-app .ic{width:20px;height:20px;flex:none}
#ci-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#ci-app .hd{display:flex;align-items:center;gap:8px;padding:2px 0 10px}
#ci-app .hd h1{flex:1;min-width:0;margin:0;font-size:17px;font-weight:750;letter-spacing:-.01em;display:flex;align-items:center;gap:8px}
#ci-app .hd h1 i{width:22px;height:22px;border-radius:7px;background:var(--grad);flex:none;box-shadow:0 3px 10px ${'rgba(120,40,170,.25)'}}
#root #ci-app .pill{height:38px;padding:0 13px;border-radius:19px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);display:flex;align-items:center;gap:5px;font-size:14px;font-weight:700}
#root #ci-app .pill .ic{width:17px;height:17px;color:var(--mu)}
#root #ci-app .iconbtn{width:38px;height:38px;border-radius:19px;display:flex;align-items:center;justify-content:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#ci-app .iconbtn .ic{width:18px;height:18px}
#ci-app .bn{display:flex;align-items:center;gap:10px;margin:0 0 10px;padding:7px 7px 7px 10px;border-radius:16px;background:var(--mg-soft);font-size:13.5px;line-height:1.3;animation:ci-in .4s both}
#ci-app .bn .tag{flex:none;font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#fff;background:var(--mg);border-radius:7px;padding:3px 6px}
#ci-app .bn span{flex:1;min-width:0}
#root #ci-app .bn button{flex:none;height:34px;padding:0 13px;border-radius:17px;background:var(--sf);font-weight:700;font-size:13.5px;color:var(--mg)}
#ci-app .hero{padding:4px 2px 0}
#ci-app .h-lab{font-size:13px;font-weight:650;color:var(--mu);display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden}
#ci-app .h-lab b{color:var(--tx);font-weight:750}
#ci-app .badge{display:inline-flex;align-items:center;gap:3px;height:20px;padding:0 7px;border-radius:10px;background:var(--grad);color:#fff;font-size:11px;font-weight:800;letter-spacing:.02em}
#ci-app .badge .ic{width:12px;height:12px}
#ci-app .big{margin:2px 0 0;font-size:46px;line-height:1.05;font-weight:850;letter-spacing:-.035em;white-space:nowrap;background:var(--grad);-webkit-background-clip:text;background-clip:text;color:transparent;padding-bottom:2px}
#ci-app .h-sub{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:6px;font-size:13.5px;color:var(--mu)}
#ci-app .h-sub span{display:flex;align-items:center;gap:6px;white-space:nowrap}
#ci-app .h-sub i{width:9px;height:9px;border-radius:3px;flex:none}
#ci-app .h-sub b{color:var(--tx);font-weight:750}
#ci-app .h-real{margin-top:4px;font-size:12.5px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #ci-app .chartwrap{position:relative;margin:6px -16px 0;width:calc(100% + 32px);max-width:none!important;height:236px;touch-action:pan-y}
#root #ci-app .chartwrap canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
#ci-app .tip{position:absolute;top:2px;transform:translateX(-50%);pointer-events:none;padding:6px 10px;border-radius:12px;background:var(--sf);border:1px solid var(--hair);box-shadow:0 6px 18px rgba(0,0,0,.12);font-size:12px;line-height:1.35;white-space:nowrap;opacity:0;transition:opacity .15s}
#ci-app .tip.on{opacity:1}
#ci-app .tip b{font-size:13px}
#ci-app .tip i{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:4px}
#ci-app .legend{display:flex;gap:12px;flex-wrap:wrap;margin:2px 2px 0;font-size:12px;color:var(--mu)}
#ci-app .legend span{display:flex;align-items:center;gap:5px;white-space:nowrap}
#ci-app .legend i{width:14px;height:3px;border-radius:2px}
#ci-app .legend .dash{background:repeating-linear-gradient(90deg,var(--mu) 0 4px,transparent 4px 7px)}
#ci-app .empty-h{display:none;padding:18px 16px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);margin-top:8px}
#ci-app .empty-h h2{margin:0 0 4px;font-size:21px;font-weight:800;letter-spacing:-.02em}
#ci-app .empty-h p{margin:0;font-size:14px;color:var(--mu);line-height:1.4}
#ci-app.empty .empty-h{display:block}
#ci-app.empty .hero,#ci-app.empty .chartwrap,#ci-app.empty .legend,#ci-app.empty .wi-card,#ci-app.empty .tb-card{display:none}
/* ruler */
#ci-app .card{margin-top:14px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);padding:14px 16px 16px}
#ci-app .c-hd{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
#ci-app .c-hd h3{margin:0;font-size:15px;font-weight:750}
#ci-app .c-hd span{font-size:12.5px;color:var(--mu);white-space:nowrap}
#ci-app .yrs{display:flex;align-items:center;gap:10px;margin-top:2px}
#root #ci-app .rstep{width:44px;height:44px;border-radius:22px;background:var(--sf2);display:flex;align-items:center;justify-content:center;flex:none}
#ci-app .yv{flex:1;text-align:center;line-height:1}
#ci-app .yv b{font-size:34px;font-weight:850;letter-spacing:-.03em}
#ci-app .yv span{font-size:15px;font-weight:650;color:var(--mu);margin-left:4px}
#ci-app .yv small{display:block;margin-top:3px;font-size:12px;color:var(--mu)}
#root #ci-app .ruler{position:relative;margin:8px -16px -4px;width:calc(100% + 32px);max-width:none!important;height:54px;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scrollbar-width:none;-webkit-mask-image:linear-gradient(90deg,transparent,#000 18%,#000 82%,transparent);mask-image:linear-gradient(90deg,transparent,#000 18%,#000 82%,transparent);touch-action:pan-x;overscroll-behavior-x:contain}
#ci-app .ruler::-webkit-scrollbar{display:none}
#root #ci-app .rin{display:flex;align-items:flex-start;height:100%;width:max-content;max-width:none!important}
#ci-app .rpad{flex:none;height:1px}
#root #ci-app .tk{flex:none;width:16px;height:100%;position:relative;scroll-snap-align:center;max-width:none!important}
#ci-app .tk::before{content:"";position:absolute;left:50%;top:4px;width:2px;margin-left:-1px;height:12px;border-radius:1px;background:var(--grid)}
#ci-app .tk.m5::before{height:20px;background:var(--mu);opacity:.55}
#ci-app .tk em{position:absolute;left:50%;top:28px;transform:translateX(-50%);font-style:normal;font-size:11.5px;font-weight:650;color:var(--mu)}
#ci-app .needle{position:absolute;left:50%;top:2px;width:4px;height:22px;margin-left:-2px;border-radius:2px;background:var(--grad);pointer-events:none;box-shadow:0 0 0 3px var(--sf)}
#ci-app .rwrap{position:relative}
/* fields */
#ci-app .fld+.fld{margin-top:16px;padding-top:14px;border-top:1px solid var(--hair)}
#ci-app .fl{display:flex;align-items:center;gap:10px}
#ci-app .flt{flex:1;min-width:0}
#ci-app .fl label{display:block;font-size:14.5px;font-weight:700}
#ci-app .fl small{display:block;font-size:12px;color:var(--mu);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #ci-app .fv{flex:none;width:132px;height:42px;min-height:0;border-radius:13px;border:1px solid var(--hair);background:var(--sf2);color:var(--tx);text-align:right;padding:0 12px;font-size:18px;font-weight:800;letter-spacing:-.01em;outline:none;font-variant-numeric:tabular-nums}
#root #ci-app .fv:focus{border-color:var(--mg);box-shadow:0 0 0 3px var(--mg-soft)}
#root #ci-app .rg{-webkit-appearance:none;appearance:none;display:block;width:100%;height:34px;min-height:0;margin:8px 0 0;background:transparent;touch-action:pan-y;--p:50%}
#ci-app .rg::-webkit-slider-runnable-track{height:8px;border-radius:4px;background:linear-gradient(90deg,var(--cy),var(--mg)) 0/var(--p) 100% no-repeat,var(--sf2)}
#ci-app .rg::-moz-range-track{height:8px;border-radius:4px;background:var(--sf2)}
#ci-app .rg::-moz-range-progress{height:8px;border-radius:4px;background:linear-gradient(90deg,var(--cy),var(--mg))}
#ci-app .rg::-webkit-slider-thumb{-webkit-appearance:none;width:28px;height:28px;margin-top:-10px;border-radius:50%;background:#fff;border:3px solid var(--mg);box-shadow:0 2px 8px rgba(0,0,0,.2)}
#ci-app .rg::-moz-range-thumb{width:22px;height:22px;border-radius:50%;background:#fff;border:3px solid var(--mg)}
#ci-app .rchips{display:flex;gap:6px;margin-top:6px}
#root #ci-app .rchips button{flex:1;min-width:0;height:46px;border-radius:13px;background:var(--sf2);font-size:11.5px;color:var(--mu);font-weight:600;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;line-height:1.1}
#ci-app .rchips button b{font-size:14.5px}
#ci-app .rchips button b{color:var(--tx);font-weight:800}
#root #ci-app .rchips button.on{background:var(--mg-soft);color:var(--mg)}
#root #ci-app .rchips button.on b{color:var(--mg)}
#ci-app .seg{display:flex;gap:4px;margin-top:10px;padding:4px;border-radius:14px;background:var(--sf2)}
#root #ci-app .seg button{flex:1;min-width:0;height:36px;border-radius:10px;font-size:13px;font-weight:700;color:var(--mu)}
#root #ci-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(0,0,0,.1)}
#ci-app .rowx{display:flex;align-items:center;gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid var(--hair)}
#ci-app .rowx .flt label{display:block;font-size:14.5px;font-weight:700}
#ci-app .rowx .flt small{display:block;font-size:12px;color:var(--mu);margin-top:1px}
#root #ci-app .tgl{position:relative;flex:none;width:52px;height:32px;border-radius:16px;background:var(--sf2);border:1px solid var(--hair)}
#ci-app .tgl i{position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25);transition:transform .25s cubic-bezier(.2,.8,.2,1)}
#root #ci-app .tgl.on{background:var(--grad);border-color:transparent}
#ci-app .tgl.on i{transform:translateX(20px)}
#ci-app .infl{display:flex;align-items:center;gap:6px;margin-top:10px}
#ci-app .infl span{flex:1;font-size:13px;color:var(--mu)}
#root #ci-app .infl button{width:40px;height:36px;border-radius:12px;background:var(--sf2);display:flex;align-items:center;justify-content:center}
#ci-app .infl b{min-width:56px;text-align:center;font-size:15px;font-weight:800}
/* what if */
#ci-app .wi-list{margin-top:8px;display:flex;flex-direction:column;gap:6px}
#root #ci-app .wi{display:flex;align-items:center;gap:12px;width:100%;min-height:56px;padding:8px 12px;border-radius:16px;background:var(--sf2);text-align:left;white-space:normal}
#ci-app .wi .wd{flex:none;width:48px;padding:0 2px;height:36px;letter-spacing:-.02em;border-radius:11px;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:850;color:#fff;background:var(--grad)}
#ci-app .wi.neg .wd{background:var(--bad)}
#ci-app .wi .wt{flex:1;min-width:0}
#ci-app .wi .wt b{display:block;font-size:14px;font-weight:700;line-height:1.25}
#ci-app .wi .wt small{display:block;font-size:12px;color:var(--mu);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ci-app .wi .wv{flex:none;font-size:15px;font-weight:850;color:var(--good);white-space:nowrap}
@media (max-width:375px){#ci-app .wi .wt b{font-size:13.5px}#ci-app .wi .wv{font-size:14px}#root #ci-app .wi{gap:10px;padding:8px 10px}}
#ci-app .wi.neg .wv{color:var(--bad)}
/* scenarios */
#root #ci-app .scs{max-width:none!important;width:calc(100% + 32px);display:flex;gap:8px;margin:10px -16px 0;padding:0 16px 2px;overflow-x:auto;scrollbar-width:none;touch-action:pan-x pan-y}
#ci-app .scs::-webkit-scrollbar{display:none}
#root #ci-app .sc{flex:none;width:136px;height:auto;padding:11px 12px;border-radius:16px;background:var(--sf2);text-align:left;white-space:normal;display:block}
#ci-app .sc b{display:block;font-size:14px;font-weight:750}
#ci-app .sc small{display:block;font-size:12px;color:var(--mu);margin-top:2px}
#ci-app .sc em{display:block;margin-top:8px;font-style:normal;font-size:16px;font-weight:850;background:var(--grad);-webkit-background-clip:text;background-clip:text;color:transparent}
#root #ci-app .sc.on{box-shadow:inset 0 0 0 2px var(--mg)}
/* table */
#ci-app .tb{margin-top:8px}
#ci-app .tr{display:grid;grid-template-columns:52px 1fr 1fr 1.15fr;gap:6px;align-items:center;padding:9px 2px;border-top:1px solid var(--hair);font-size:13.5px}
#ci-app .tr span{text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ci-app .tr span:first-child{text-align:left;font-weight:700}
#ci-app .tr.th{border-top:0;font-size:11.5px;font-weight:700;color:var(--mu);text-transform:uppercase;letter-spacing:.05em;padding-top:0}
#ci-app .tr .g{color:var(--mg);font-weight:650}
#ci-app .tr .b{font-weight:800}
#ci-app .tr.snow{background:linear-gradient(90deg,var(--mg-soft),transparent);border-radius:8px}
#root #ci-app .more{width:100%;height:44px;margin-top:6px;border-radius:14px;background:var(--sf2);font-weight:700;font-size:14px;display:flex;align-items:center;justify-content:center;gap:4px}
#ci-app .more .ic{width:18px;height:18px;transition:transform .25s}
#ci-app .more.on .ic{transform:rotate(180deg)}
/* saved */
#ci-app .pl{display:flex;align-items:center;gap:2px;padding:6px 0;border-top:1px solid var(--hair);animation:ci-in .35s both}
#ci-app .pl:first-child{border-top:0}
#root #ci-app .pl-main{flex:1;min-width:0;display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:8px;row-gap:2px;align-items:baseline;text-align:left;padding:7px 4px 7px 2px;white-space:normal}
#ci-app .pl-main .pv{font-size:15px;font-weight:800;text-align:right;white-space:nowrap}
#ci-app .pl-main .pd{font-size:11.5px;font-weight:700;text-align:right;white-space:nowrap}
#ci-app .pl-main b{display:flex;align-items:center;gap:6px;font-size:14.5px;font-weight:700;white-space:nowrap;overflow:hidden}
#ci-app .pl-main .pn{min-width:0;overflow:hidden;text-overflow:ellipsis}
#ci-app .pl-main b em{flex:none;font-style:normal;font-size:9.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mg);background:var(--mg-soft);border-radius:5px;padding:1px 4px;vertical-align:1px}
#ci-app .pl-main small{display:block;min-width:0;font-size:12px;line-height:1.35;color:var(--mu)}
#ci-app .pl-v{flex:none;text-align:right;font-size:15px;font-weight:800}
#ci-app .pl-v small{display:block;font-size:11.5px;font-weight:700;margin-top:1px}
#root #ci-app .pl .iconbtn{flex:none;width:36px;height:44px;border-radius:14px!important;box-shadow:none;background:transparent;border:0;color:var(--mu)}
#root #ci-app .pl .iconbtn.on{background:var(--mg-soft);color:var(--mg)}
#ci-app .pl-empty{padding:12px 0 2px;font-size:13.5px;color:var(--mu);line-height:1.4}
#ci-app .sk{height:52px;border-radius:14px;margin-top:8px;background:linear-gradient(90deg,var(--sf2) 30%,var(--sf) 50%,var(--sf2) 70%) 0/300% 100%;animation:ci-sh 1.3s linear infinite}
#ci-app .err{display:flex;align-items:center;gap:10px;padding:12px 0 2px;font-size:13.5px;color:var(--bad)}
#ci-app .err span{flex:1}
#root #ci-app .cta{height:46px;padding:0 18px;border-radius:23px;background:var(--grad);color:#fff;font-weight:750;font-size:15px;display:inline-flex;align-items:center;justify-content:center;gap:6px;box-shadow:0 6px 18px rgba(150,40,170,.25)}
#root #ci-app .cta.sm{height:38px;padding:0 14px;font-size:13.5px;box-shadow:none}
#root #ci-app .cta.wide{width:100%;margin-top:10px}
#ci-app .foot{margin:16px 4px 0;font-size:11.5px;line-height:1.45;color:var(--mu);text-align:center}
/* sheet */
#ci-app .layer{position:absolute;inset:0;z-index:20;pointer-events:none}
#ci-app .layer.on{pointer-events:auto}
#ci-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#ci-app .layer.on .scrim{opacity:1}
#root #ci-app .sheet{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:86%!important;overflow:auto;border-radius:24px 24px 0 0;background:var(--sf);padding:0 16px max(20px,env(safe-area-inset-bottom));transform:translateY(105%);transition:transform .32s cubic-bezier(.2,.8,.2,1);box-shadow:0 -10px 40px rgba(0,0,0,.2)}
#root #ci-app .layer.on .sheet{transform:translateY(0)}
#ci-app .grip{display:flex;justify-content:center;padding:9px 0 4px;touch-action:none}
#ci-app .grip i{width:38px;height:5px;border-radius:3px;background:var(--hair)}
#ci-app .sh-hd{display:flex;align-items:center;gap:10px;padding:2px 0 10px;touch-action:none}
#ci-app .sh-hd h3{flex:1;margin:0;font-size:19px;font-weight:800}
#root #ci-app .sh-hd .iconbtn{box-shadow:none;background:var(--sf2);border:0}
#root #ci-app .nin{width:100%;height:50px;min-height:0;border-radius:15px;border:1px solid var(--hair);background:var(--sf2);color:var(--tx);padding:0 14px;font-size:17px;font-weight:650;outline:none}
#root #ci-app .nin:focus{border-color:var(--mg)}
#ci-app .sh-sum{margin:10px 2px 0;font-size:13.5px;color:var(--mu);line-height:1.4}
#root #ci-app .cur-row{display:flex;align-items:center;gap:12px;width:100%;height:50px;padding:0 6px;border-radius:14px;text-align:left}
#ci-app .cur-row b{width:46px;font-weight:800}
#ci-app .cur-row span{flex:1;color:var(--mu)}
#root #ci-app .cur-row.on{background:var(--mg-soft);color:var(--mg)}
/* toast */
#root #ci-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:48px;border-radius:22px;background:var(--toast);color:#fff;font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #ci-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#ci-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:4px}
#root #ci-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#f6a8ff;font-weight:750}
#ci-app .toast.noact{padding-right:16px}
#ci-app .toast.noact button{display:none}
#root #ci-app .fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:25}
/* compact card */
#ci-app.compact .scroll{padding:10px 14px 8px;overflow:hidden}
#ci-app.compact :is(.hd,.bn,.card,.foot,.legend,.h-real){display:none!important}
#ci-app.compact .big{font-size:36px}
#ci-app.compact .h-sub{font-size:12.5px;margin-top:3px}
#root #ci-app.compact .chartwrap{height:var(--ch,150px);margin:4px -14px 0;width:calc(100% + 28px)}
@keyframes ci-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes ci-sh{to{background-position:-300% 0}}
@keyframes ci-pop{0%{transform:scale(1)}40%{transform:scale(1.04)}100%{transform:scale(1)}}
#ci-app .pop{animation:ci-pop .45s cubic-bezier(.2,.8,.2,1)}
#ci-app .stag>*{animation:ci-in .4s both}
@media (max-width:375px){#ci-app .h-sub .mx{display:none}}
@media (prefers-reduced-motion:reduce){#ci-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll">
  <div class="hd"><h1><i></i>Compound Interest</h1><button class="pill" data-act="cur" aria-label="Currency"><span class="cur-l">USD</span>${ic(I.chev)}</button><button class="iconbtn" data-act="save" aria-label="Save plan">${ic(I.save)}</button></div>
  <div class="bn" hidden><span class="tag">Example</span><span>Age 25, $400 a month at 7%. Tweak anything.</span><button data-act="blank">Start blank</button></div>
  <section class="hero" aria-live="polite">
    <div class="h-lab"></div>
    <div class="big">$0</div>
    <div class="h-sub"></div>
    <div class="h-real"></div>
  </section>
  <div class="chartwrap"><canvas class="cv" aria-label="Growth chart"></canvas><div class="tip"></div></div>
  <div class="legend"></div>
  <div class="empty-h"><h2>Plant a number</h2><p>Add a starting amount or a monthly deposit to watch it grow, or pick a scenario below.</p><button class="cta" data-sc="retire" style="margin-top:14px">${ic(I.spark)}Try an example</button></div>
  <div class="card yr-card">
    <div class="c-hd"><h3>How long</h3><span class="yr-end"></span></div>
    <div class="yrs"><button class="rstep" data-yr="-1" aria-label="One year less">${ic(I.minus)}</button><div class="yv"><b class="yv-n">30</b><span>years</span></div><button class="rstep" data-yr="1" aria-label="One year more">${ic(I.plus)}</button></div>
    <div class="rwrap"><div class="ruler" aria-label="Years"><div class="rin"></div></div><div class="needle"></div></div>
  </div>
  <div class="card inputs">
    ${fieldHtml('start')}${fieldHtml('monthly')}${fieldHtml('rate')}
    <div class="rowx" style="display:block"><div class="flt"><label>Compounding</label><small>How often interest is added</small></div>
      <div class="seg">${FREQS.map(([n, l]) => `<button data-freq="${n}">${l}</button>`).join('')}</div></div>
    <div class="rowx"><div class="flt"><label>Today’s money</label><small>Take inflation out of the result</small></div><button class="tgl" data-act="real" role="switch" aria-label="Show in today’s money"><i></i></button></div>
    <div class="infl" hidden><span>Inflation per year</span><button data-infl="-0.5" aria-label="Less inflation">${ic(I.minus)}</button><b class="infl-v">2.5%</b><button data-infl="0.5" aria-label="More inflation">${ic(I.plus)}</button></div>
  </div>
  <div class="card wi-card"><div class="c-hd"><h3>What if…</h3><span>Tap to apply</span></div><div class="wi-list"></div></div>
  <div class="card sc-card"><div class="c-hd"><h3>Try a scenario</h3><span>One tap</span></div><div class="scs"></div></div>
  <div class="card tb-card"><div class="c-hd"><h3>Year by year</h3><span class="tb-sub"></span></div><div class="tb"></div><button class="more" data-act="years"><span>Show every year</span>${ic(I.chev)}</button></div>
  <div class="card pl-card"><div class="c-hd"><h3>Saved plans</h3><span class="pl-sub"></span></div><div class="pls"><div class="sk"></div><div class="sk"></div></div><button class="cta wide" data-act="save">${ic(I.save)}Save this plan</button></div>
  <p class="foot">Estimates assume a steady return every year and deposits at the end of each month, before taxes and fees. Real markets go up and down. Not financial advice.</p>
</div>
<canvas class="fx"></canvas>
<div class="layer"></div>
<div class="toast noact" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()
  const $ = (s) => app.querySelector(s)
  const $$ = (s) => [...app.querySelectorAll(s)]
  const scroller = $('.scroll')
  const cv = $('.cv')
  const g = cv.getContext('2d')
  const fx = $('.fx')

  // ───────────────────────── slider mapping ─────────────────────────
  const fmax = (f) => f === 'rate' ? FIELDS.rate.max : FIELDS[f].max * factor()
  const toPos = (f, v) => f === 'rate' ? clamp(v / 15, 0, 1) * 1000 : Math.pow(clamp(v / fmax(f), 0, 1), 1 / FIELDS[f].curve) * 1000
  const nice = (v) => {
    const f = factor()
    const s = v < 100 * f ? 5 * f : v < 1000 * f ? 10 * f : v < 10000 * f ? 50 * f : v < 100000 * f ? 500 * f : 5000 * f
    return Math.round(v / s) * s
  }
  const fromPos = (f, p) => f === 'rate' ? Math.round(p / 1000 * 150) / 10 : nice(Math.pow(p / 1000, FIELDS[f].curve) * fmax(f))
  const fieldText = (f) => f === 'rate' ? nfPct.format(plan.rate) + '%' : money(plan[f])
  function syncInputs(except) {
    for (const f of ['start', 'monthly', 'rate']) {
      const inp = $('#ci-' + f)
      if (f !== except && document.activeElement !== inp) inp.value = fieldText(f)
      const rg = $(`[data-rg=${f}]`)
      if (f !== except) rg.value = String(Math.round(toPos(f, plan[f])))
      rg.style.setProperty('--p', (rg.value / 10) + '%')
    }
    $$('[data-rate]').forEach((b) => b.classList.toggle('on', Number(b.dataset.rate) === plan.rate))
    $$('[data-freq]').forEach((b) => b.classList.toggle('on', Number(b.dataset.freq) === plan.freq))
    const t = $('.tgl'); t.classList.toggle('on', real); t.setAttribute('aria-checked', String(real))
    $('.infl').hidden = !real
    $('.infl-v').textContent = nfPct.format(plan.infl) + '%'
    $('.cur-l').textContent = cur
  }

  // ───────────────────────── ruler ─────────────────────────
  const TK = 16
  const ruler = $('.ruler'), rin = $('.rin')
  rin.innerHTML = `<div class="rpad"></div>${Array.from({ length: 60 }, (_, k) => { const y = k + 1; return `<div class="tk${y % 5 === 0 || y === 1 ? ' m5' : ''}">${y % 5 === 0 || y === 1 ? `<em>${y}</em>` : ''}</div>` }).join('')}<div class="rpad"></div>`
  let rulerLock = false, rulerT = 0
  function sizeRuler() {
    const w = ruler.clientWidth || 360
    rin.querySelectorAll('.rpad').forEach((p) => { p.style.width = (w / 2 - TK / 2) + 'px' })
  }
  function setRuler(years) {
    rulerLock = true
    ruler.scrollLeft = (years - 1) * TK
    clearTimeout(rulerT); rulerT = later(() => { rulerLock = false }, 120)
  }
  ruler.addEventListener('scroll', () => {
    if (rulerLock) return
    const y = clamp(Math.round(ruler.scrollLeft / TK) + 1, 1, 60)
    if (y !== plan.years) { plan.years = y; dirty(); refresh({ animate: false, keepRuler: true }) }
  }, { passive: true })

  // ───────────────────────── chart ─────────────────────────
  let cw = 0, chh = 0, dpr = 1
  function sizeCanvas() {
    const box = cv.parentElement.getBoundingClientRect()
    dpr = Math.min(3, window.devicePixelRatio || 1)
    cw = Math.max(200, box.width); chh = Math.max(100, box.height)
    cv.width = Math.round(cw * dpr); cv.height = Math.round(chh * dpr)
    const fb = app.getBoundingClientRect()
    fx.width = Math.round(fb.width * dpr); fx.height = Math.round(fb.height * dpr)
  }
  let shown = null // { bal:[], con:[], real:[], max }
  let target = null
  let anim = null
  let scrubM = -1
  const PAD = { l: 16, r: 62, t: 26, b: 26 }
  const niceScale = (v) => {
    if (!(v > 0)) return { max: 4, step: 1 }
    const e0 = Math.pow(10, Math.floor(Math.log10(v / 5)))
    for (const e of [e0, e0 * 10]) for (const k of [1, 2, 2.5, 5]) {
      const st = k * e, n = Math.ceil(v / st)
      if (n <= 5) return { max: Math.max(3, n) * st, step: st }
    }
    return { max: v, step: v / 4 }
  }
  function buildTarget() {
    const M = calc.M
    const bal = Array.from(calc.bal), con = Array.from(calc.con)
    const rl = real ? bal.map((v, m) => deflate(v, m)) : null
    const gh = ghostPlan()
    const ghost = gh ? Array.from(sim(gh).bal) : null
    let mx = bal[M]
    if (ghost) mx = Math.max(mx, ghost[ghost.length - 1])
    const sc = niceScale(mx * 1.03)
    return { M: Math.max(M, ghost ? ghost.length - 1 : 0), bal, con, real: rl, ghost, max: sc.max, step: sc.step }
  }
  const resample = (arr, n) => {
    if (!arr) return null
    const out = new Array(n + 1)
    const L = arr.length - 1
    for (let i = 0; i <= n; i++) { const x = (i / n) * L, a = Math.floor(x), b = Math.min(L, a + 1); out[i] = arr[a] + (arr[b] - arr[a]) * (x - a) }
    return out
  }
  function draw(s) {
    if (!cw) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, cw, chh)
    if (!s) return
    const W = cw - PAD.l - PAD.r, H = chh - PAD.t - PAD.b
    const X = (m) => PAD.l + (m / s.M) * W
    const Y = (v) => PAD.t + H - (clamp(v, 0, s.max) / s.max) * H
    // grid + y labels
    g.font = `600 11px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif`
    g.textBaseline = 'middle'; g.textAlign = 'left'
    // the step follows the tweened max: a stale small step on a big max meant a million grid lines
    const st = Math.max(s.step || 0, s.max / 8)
    for (let k = 0; k <= 8 && k * st <= s.max * 1.0001; k++) {
      const v = k * st, y = Y(v)
      g.strokeStyle = P.grid; g.lineWidth = 1
      g.setLineDash(k === 0 ? [] : [2, 4])
      g.beginPath(); g.moveTo(PAD.l, Math.round(y) + 0.5); g.lineTo(PAD.l + W, Math.round(y) + 0.5); g.stroke()
      if (k > 0) { g.fillStyle = P.mu; g.fillText(moneyAxis(v), PAD.l + W + 14, y) }
    }
    g.setLineDash([])
    // x labels
    g.textBaseline = 'alphabetic'
    const yrs = s.M / 12
    const step = yrs <= 6 ? 1 : yrs <= 12 ? 2 : yrs <= 25 ? 5 : 10
    g.fillStyle = P.mu
    for (let y = 0; y <= yrs; y += step) {
      const x = X(y * 12)
      g.textAlign = y === 0 ? 'left' : 'center'
      if (yrs - y < step * 0.45 && y !== 0) continue
      g.fillText(y === 0 ? 'Now' : `${y}y`, x, chh - 8)
    }
    g.textAlign = 'right'; g.fillStyle = P.tx; g.fillText(`${yrs}y`, PAD.l + W + 6, chh - 8)
    const n = s.bal.length - 1
    const stepPx = Math.max(1, Math.floor(s.M / Math.max(60, W)))
    const path = (arr, base) => {
      const n = arr.length - 1
      g.beginPath()
      g.moveTo(X(0), Y(arr[0]))
      for (let m = stepPx; m < n; m += stepPx) g.lineTo(X(m), Y(arr[m]))
      g.lineTo(X(n), Y(arr[n]))
      if (base) { for (let m = n; m >= 0; m -= stepPx) g.lineTo(X(m), Y(base[m])); g.lineTo(X(0), Y(base[0])); g.closePath() }
    }
    const zero = new Array(n + 1).fill(0)
    // contributions area
    let gr = g.createLinearGradient(0, PAD.t, 0, PAD.t + H)
    gr.addColorStop(0, rgba(P.cy, dark ? 0.55 : 0.5)); gr.addColorStop(1, rgba(P.cy, dark ? 0.2 : 0.16))
    path(s.con, zero); g.fillStyle = gr; g.fill()
    // growth area
    gr = g.createLinearGradient(0, PAD.t, 0, PAD.t + H)
    gr.addColorStop(0, rgba(P.mg, dark ? 0.6 : 0.5)); gr.addColorStop(1, rgba(P.mg, dark ? 0.12 : 0.08))
    path(s.bal, s.con); g.fillStyle = gr; g.fill()
    // lines
    g.lineJoin = 'round'; g.lineCap = 'round'
    path(s.con); g.strokeStyle = P.cy; g.lineWidth = 1.6; g.stroke()
    const lg = g.createLinearGradient(PAD.l, 0, PAD.l + W, 0)
    lg.addColorStop(0, P.cy); lg.addColorStop(1, P.mg)
    path(s.bal); g.strokeStyle = lg; g.lineWidth = 3; g.stroke()
    if (s.real) { path(s.real); g.setLineDash([5, 5]); g.strokeStyle = P.tx; g.globalAlpha = 0.7; g.lineWidth = 1.8; g.stroke(); g.globalAlpha = 1; g.setLineDash([]) }
    if (s.ghost) { path(s.ghost); g.setLineDash([2, 5]); g.strokeStyle = P.mu; g.lineWidth = 2.2; g.stroke(); g.setLineDash([]) }
    // snowball marker
    const sm = anim ? -1 : calc.snow
    if (sm > 0 && sm < n && scrubM < 0) {
      const x = X(sm), y = Y(s.bal[sm])
      g.strokeStyle = rgba(P.mg, 0.5); g.lineWidth = 1; g.setLineDash([3, 3])
      g.beginPath(); g.moveTo(x + 0.5, y); g.lineTo(x + 0.5, PAD.t + H); g.stroke(); g.setLineDash([])
      g.fillStyle = P.sf; g.beginPath(); g.arc(x, y, 5.5, 0, 7); g.fill()
      g.strokeStyle = P.mg; g.lineWidth = 2.5; g.stroke()
      g.font = `750 11.5px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif`
      const lab = `Snowball · yr ${Math.ceil(sm / 12)}`
      const tw = g.measureText(lab).width
      let lx = clamp(x - tw / 2 - 8, PAD.l, PAD.l + W - tw - 30), ly = clamp(y - 30, 2, PAD.t + H - 22)
      g.fillStyle = P.mg; roundRect(lx, ly, tw + 16, 20, 10); g.fill()
      g.fillStyle = '#fff'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(lab, lx + 8, ly + 10.5)
    }
    // end dot
    if (scrubM < 0) {
      const x = X(n), y = Y(s.bal[n])
      g.fillStyle = rgba(P.mg, 0.22); g.beginPath(); g.arc(x, y, 9, 0, 7); g.fill()
      g.fillStyle = P.mg; g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fill()
    } else {
      const m = clamp(scrubM, 0, n), x = X(m)
      g.strokeStyle = P.tx; g.globalAlpha = 0.35; g.lineWidth = 1
      g.beginPath(); g.moveTo(x + 0.5, PAD.t - 4); g.lineTo(x + 0.5, PAD.t + H); g.stroke(); g.globalAlpha = 1
      for (const [v, c] of [[s.con[m], P.cy], [s.bal[m], P.mg]]) { g.fillStyle = P.sf; g.beginPath(); g.arc(x, Y(v), 5.5, 0, 7); g.fill(); g.strokeStyle = c; g.lineWidth = 2.5; g.stroke() }
    }
  }
  function roundRect(x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath() }

  // ───────────────────────── tween + fx loop (one rAF) ─────────────────────────
  let raf = 0
  let heroFrom = 0, heroTo = 0, heroT0 = 0, heroShown = 0
  const HERO_MS = 520, CH_MS = 460
  let parts = []
  const ease = (t) => 1 - Math.pow(1 - t, 3)
  function frame(now) {
    if (anim) {
      const t = clamp((now - anim.t0) / CH_MS, 0, 1), e = ease(t)
      const a = anim.from, b = anim.to
      const lerp = (x, y) => x && y ? y.map((v, i) => x[i] + (v - x[i]) * e) : y
      const mx = a.max + (b.max - a.max) * e
      shown = { step: t >= 1 ? b.step : niceScale(mx / 1.03).step, M: Math.round(a.M + (b.M - a.M) * e), bal: lerp(a.bal, b.bal), con: lerp(a.con, b.con), real: lerp(a.real, b.real), ghost: lerp(a.ghost, b.ghost), max: mx }
      if (t >= 1) { anim = null; shown = b }
      draw(shown)
    }
    if (heroT0) {
      const t = clamp((now - heroT0) / HERO_MS, 0, 1)
      heroShown = heroFrom + (heroTo - heroFrom) * ease(t)
      $('.big').textContent = money(heroShown)
      if (t >= 1) heroT0 = 0
    }
    if (parts.length) drawFx()
  }
  const busy = () => !!anim || !!heroT0 || parts.length > 0
  function loop(now) {
    frame(now)
    raf = busy() && !ctx.paused && alive ? requestAnimationFrame(loop) : 0
  }
  function kick() { if (!raf && !ctx.paused && alive) raf = requestAnimationFrame(loop) }
  // headless/background safety net: always land on the final frame
  function settleLater(ms) { later(() => { if (anim || heroT0) { frame(performance.now() + 1e5) } }, ms) }
  cleanups.push(() => { if (raf) cancelAnimationFrame(raf); raf = 0 })

  function drawFx() {
    const c = fx.getContext('2d')
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    c.clearRect(0, 0, fx.width, fx.height)
    parts = parts.filter((p) => p.life > 0)
    for (const p of parts) {
      p.vy += 0.16; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life -= 1
      c.save(); c.translate(p.x, p.y); c.rotate(p.r); c.globalAlpha = Math.min(1, p.life / 30)
      c.fillStyle = p.c; c.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); c.restore()
    }
    if (!parts.length) c.clearRect(0, 0, fx.width, fx.height)
  }
  function burst() {
    if (reduced) return
    const b = $('.big').getBoundingClientRect(), a = app.getBoundingClientRect()
    const cx = b.left - a.left + Math.min(b.width, 220) / 2, cy = b.top - a.top + b.height / 2
    const cols = [P.cy, P.mg, '#ffd166', mix(P.cy, P.mg, 0.5)]
    for (let i = 0; i < 70; i++) {
      const an = Math.random() * Math.PI * 2, sp = 2 + Math.random() * 5
      parts.push({ x: cx, y: cy, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp - 3, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, s: 6 + Math.random() * 6, c: cols[i % cols.length], life: 60 + Math.random() * 40 })
    }
    kick()
    later(() => { parts = []; const c = fx.getContext('2d'); c.clearRect(0, 0, fx.width, fx.height) }, 2600)
  }

  // ───────────────────────── render pieces ─────────────────────────
  const MILLION = () => 1e6 * factor()
  let lastFinal = null
  function heroAt(m) {
    const M = calc.M
    const mm = m < 0 ? M : m
    const bal = calc.bal[mm], con = calc.con[mm], grow = bal - con
    const yNow = new Date().getFullYear()
    const yrsAt = mm / 12
    const when = mm === 0 ? 'Today' : Number.isInteger(yrsAt) ? `In ${yr(yrsAt)}` : `In ${Math.floor(yrsAt)} yr ${mm % 12} mo`
    const badge = bal >= MILLION() ? `<span class="badge">${ic(I.spark)}Millionaire</span>` : ''
    $('.h-lab').innerHTML = `${esc(when)} · <b>${yNow + Math.round(yrsAt)}</b>${badge}`
    const mult = con > 0 ? bal / con : 0
    $('.h-sub').innerHTML = `<span><i style="background:var(--cy)"></i>You put in <b>${moneyC(con)}</b></span><span><i style="background:var(--mg)"></i>Growth <b>${grow >= 0 ? '+' : ''}${moneyC(grow)}</b></span>${mult >= 1.05 ? `<span class="mx"><b>×${nfX.format(mult)}</b></span>` : ''}`
    $('.h-real').textContent = real ? `≈ ${money(deflate(bal, mm))} in today’s money at ${nfPct.format(plan.infl)}% inflation` : (calc.im > 0 && plan.rate > 0 ? `At ${nfPct.format(plan.rate)}% a year, money doubles about every ${nfX.format(Math.log(2) / Math.log(1 + calc.im) / 12)} years` : '')
    return bal
  }
  function setHero(v, animate) {
    if (!animate || reduced) { heroT0 = 0; heroShown = v; $('.big').textContent = money(v); return }
    heroFrom = heroShown; heroTo = v; heroT0 = performance.now(); kick(); settleLater(HERO_MS + 250)
  }
  function updLegend() {
    const gh = ghostPlan()
    $('.legend').innerHTML = `<span><i style="background:var(--cy)"></i>Deposits</span><span><i style="background:var(--mg)"></i>Growth</span>${real ? `<span><i class="dash" style="background:repeating-linear-gradient(90deg,var(--tx) 0 4px,transparent 4px 7px)"></i>Today’s money</span>` : ''}${gh ? `<span><i class="dash"></i>${esc(gh.name)}</span>` : ''}`
  }
  function updYears() {
    $('.yv-n').textContent = plan.years
    const y = new Date().getFullYear() + plan.years
    $('.yr-end').textContent = `Until ${y}`
  }
  function updWhatIf() {
    const base = calc.bal[calc.M]
    const f = factor()
    const add = 100 * f
    const rows = []
    if (plan.years <= 55) rows.push({ k: 'sooner', a: 'Started 5 years sooner', t: 'Start sooner', s: `${yr(plan.years + 5)}, not ${plan.years}`, d: '+5y', v: finalOf({ ...plan, years: plan.years + 5 }) - base })
    rows.push({ k: 'more', a: `Added ${money(add)} a month`, t: `Add ${money(add)} a month`, s: `${money(plan.monthly + add)}/mo, not ${money(plan.monthly)}`, d: '+' + nf(true).format(add).replace(/\.0(?=\D|$)/, ''), v: finalOf({ ...plan, monthly: plan.monthly + add }) - base })
    rows.push({ k: 'rate', a: 'Return up 1%', t: 'Earn 1% more', s: `${nfPct.format(plan.rate + 1)}% a year, not ${nfPct.format(plan.rate)}%`, d: '+1%', v: finalOf({ ...plan, rate: plan.rate + 1 }) - base })
    if (plan.years > 5) rows.push({ k: 'wait', a: 'Started 5 years later', t: 'Wait 5 years', s: 'The cost of delay', d: '−5y', v: finalOf({ ...plan, years: plan.years - 5 }) - base })
    $('.wi-list').innerHTML = rows.map((r) => `<button class="wi${r.v < 0 ? ' neg' : ''}" data-wi="${r.k}" data-msg="${esc(r.a)}"><span class="wd">${esc(r.d)}</span><span class="wt"><b>${esc(r.t)}</b><small>${esc(r.s)}</small></span><span class="wv">${r.v >= 0 ? '+' : '−'}${moneyC(Math.abs(r.v))}</span></button>`).join('')
  }
  function updScen() {
    $('.scs').innerHTML = SCEN.map((s) => { const p = fromScen(s); return `<button class="sc${plan.name === s.name && Math.abs(plan.monthly - p.monthly) < 1 && plan.years === p.years && Math.abs(plan.start - p.start) < 1 ? ' on' : ''}" data-sc="${s.k}"><b>${esc(s.name)}</b><small>${esc(s.sub.replace('$', symbol()))}</small><em>${moneyC(finalOf(p))}</em></button>` }).join('')
  }
  function updTable() {
    const ys = []
    const Y = plan.years
    if (allYears || Y <= 10) for (let y = 1; y <= Y; y++) ys.push(y)
    else { ys.push(1); for (let y = 5; y < Y; y += 5) ys.push(y); ys.push(Y) }
    const snowY = calc.snow > 0 ? Math.ceil(calc.snow / 12) : -1
    $('.tb').innerHTML = `<div class="tr th"><span>Year</span><span>Put in</span><span>Growth</span><span>Balance</span></div>` + ys.map((y) => {
      const m = y * 12, k = real ? deflate(1, m) : 1, b = calc.bal[m] * k, c = calc.con[m] * k
      return `<div class="tr${y === snowY ? ' snow' : ''}"><span>${y}</span><span>${moneyC(c)}</span><span class="g">${moneyC(b - c)}</span><span class="b">${moneyC(b)}</span></div>`
    }).join('')
    const more = $('.more')
    more.hidden = Y <= 10
    more.classList.toggle('on', allYears)
    more.querySelector('span').textContent = allYears ? 'Show milestones' : 'Show every year'
    $('.tb-sub').textContent = real ? 'In today’s money' : snowY > 0 ? `Growth wins from year ${snowY}` : ''
  }
  function ghostPlan() { const s = ghostId && saved.find((x) => x.id === ghostId); return s || null }
  function updSaved() {
    const box = $('.pls')
    $('.pl-sub').textContent = storeState === 'ok' && saved.length ? 'Compared with the plan above' : ''
    if (storeState === 'loading') { box.innerHTML = '<div class="sk"></div><div class="sk"></div>'; return }
    if (storeState === 'error') { box.innerHTML = `<div class="err"><span>Couldn’t load your saved plans.</span><button class="cta sm" data-act="retry">Retry</button></div>`; return }
    if (!saved.length) { box.innerHTML = `<div class="pl-empty">Save a plan to keep it, and pin it to compare its curve with the one on screen.</div>`; return }
    const base = calc.bal[calc.M]
    const cc = (v) => v < 1000 * factor() ? money(v) : nf(true).format(v)
    box.innerHTML = saved.map((s) => {
      const f = finalOf(s)
      const d = f - base
      return `<div class="pl" data-id="${esc(s.id)}"><button class="pl-main" data-load="${esc(s.id)}"><b><span class="pn">${esc(s.name)}</span>${s.sample ? '<em>Example</em>' : ''}</b><span class="pv">${moneyC(f)}</span><small>${s.start > 0 ? cc(s.start) + '&nbsp;+&nbsp;' : ''}${cc(s.monthly)}/mo · ${nfPct.format(s.rate)}% · ${s.years}&nbsp;yrs</small><span class="pd" style="color:${Math.abs(d) < 1 ? 'var(--mu)' : d > 0 ? 'var(--good)' : 'var(--bad)'}">${Math.abs(d) < 1 ? 'same' : (d > 0 ? '+' : '−') + moneyC(Math.abs(d))}</span></button><button class="iconbtn${ghostId === s.id ? ' on' : ''}" data-ghost="${esc(s.id)}" aria-label="Compare on chart" aria-pressed="${ghostId === s.id}">${ic(I.pin)}</button><button class="iconbtn" data-del="${esc(s.id)}" aria-label="Delete">${ic(I.trash)}</button></div>`
    }).join('')
  }
  function updBanner() { $('.bn').hidden = !example }

  function dirty() { if (example) { example = false; updBanner() } persist() }
  function refresh({ animate = true, keepRuler = false, except = null } = {}) {
    calc = sim(plan)
    app.classList.toggle('empty', isEmpty())
    syncInputs(except)
    updYears()
    if (!keepRuler) setRuler(plan.years)
    const fin = heroAt(scrubM)
    setHero(fin, animate)
    const nt = buildTarget()
    if (animate && shown && !reduced) {
      const n = nt.bal.length - 1, gn = nt.ghost ? nt.ghost.length - 1 : 0
      anim = { t0: performance.now(), from: { M: shown.M, bal: resample(shown.bal, n), con: resample(shown.con, n), real: nt.real ? resample(shown.real || shown.bal, n) : null, ghost: nt.ghost ? resample(shown.ghost || nt.ghost, gn) : null, max: shown.max }, to: nt }
      target = nt; kick(); settleLater(CH_MS + 250)
    } else { anim = null; shown = target = nt; draw(shown) }
    updLegend(); updWhatIf(); updTable(); updSaved()
    if (lastFinal !== null && lastFinal < MILLION() && fin >= MILLION() && animate) burst()
    lastFinal = fin
    clearTimeout(scenT); scenT = later(updScen, 60)
  }
  let scenT = 0

  // ───────────────────────── scrub ─────────────────────────
  const tip = $('.tip')
  let scrubbing = false, sx0 = 0, sy0 = 0, scrubPid = null
  function scrubTo(clientX) {
    const r = cv.getBoundingClientRect()
    const W = r.width - PAD.l - PAD.r
    const SM = shown ? shown.M : calc.M
    const m = Math.min(calc.M, Math.round(clamp((clientX - r.left - PAD.l) / W, 0, 1) * SM / 12) * 12)
    if (m === scrubM) return
    scrubM = m
    heroAt(m); heroT0 = 0; $('.big').textContent = money(calc.bal[m])
    draw(shown)
    const x = PAD.l + (m / SM) * W
    const c = calc.con[m], b = calc.bal[m]
    tip.innerHTML = `<b>Year ${m / 12}</b> · ${moneyC(b)}<br><i style="background:var(--cy)"></i>${moneyC(c)} &nbsp;<i style="background:var(--mg)"></i>+${moneyC(b - c)}`
    tip.classList.add('on')
    const tw = tip.offsetWidth || 140
    tip.style.left = clamp(x, tw / 2 + 6, r.width - tw / 2 - 6) + 'px'
  }
  function endScrub() {
    scrubbing = false; scrubPid = null
    if (scrubM < 0) return
    scrubM = -1; tip.classList.remove('on')
    const fin = heroAt(-1); heroShown = calc.bal[calc.M]; setHero(fin, false); draw(shown)
  }
  cv.addEventListener('pointerdown', (e) => { if (isEmpty()) return; sx0 = e.clientX; sy0 = e.clientY; scrubPid = e.pointerId; if (e.pointerType === 'mouse') { scrubbing = true; scrubTo(e.clientX) } })
  cv.addEventListener('pointermove', (e) => {
    if (scrubPid !== e.pointerId) return
    if (!scrubbing) { if (Math.abs(e.clientX - sx0) > 8 && Math.abs(e.clientX - sx0) > Math.abs(e.clientY - sy0)) { scrubbing = true; try { cv.setPointerCapture(e.pointerId) } catch {} } else return }
    scrubTo(e.clientX)
  })
  cv.addEventListener('pointerup', (e) => { if (!scrubbing && scrubPid === e.pointerId && Math.abs(e.clientX - sx0) < 8) { scrubTo(e.clientX); later(endScrub, 1600); scrubPid = null; return } endScrub() })
  cv.addEventListener('pointercancel', endScrub)

  // ───────────────────────── inputs ─────────────────────────
  for (const f of ['start', 'monthly', 'rate']) {
    const rg = $(`[data-rg=${f}]`), inp = $('#ci-' + f)
    rg.addEventListener('input', () => { plan[f] = fromPos(f, Number(rg.value)); dirty(); refresh({ animate: false, except: f }); inp.value = fieldText(f) })
    inp.addEventListener('focus', () => { inp.value = f === 'rate' ? String(plan.rate) : String(Math.round(plan[f])); later(() => { try { inp.select() } catch {} }, 0) })
    const commit = () => {
      const v = f === 'rate' ? parseFloat(String(inp.value).replace(/[^0-9.-]/g, '')) : parseAmt(inp.value)
      if (Number.isFinite(v)) { plan[f] = f === 'rate' ? clamp(Math.round(v * 100) / 100, -10, 40) : clamp(Math.round(v), 0, f === 'start' ? 1e10 : 1e8); dirty(); refresh({}) }
      inp.value = fieldText(f)
    }
    inp.addEventListener('change', commit)
    inp.addEventListener('blur', () => { inp.value = fieldText(f) })
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commit(); inp.blur() } })
  }

  // ───────────────────────── sheet & toast ─────────────────────────
  const layer = $('.layer')
  let sheetDrag = null
  function openSheet(title, body, onOpen) {
    $('.toast').classList.remove('on'); undoFn = null
    layer.innerHTML = `<div class="scrim" data-x></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grip"><i></i></div><div class="sh-hd"><h3>${esc(title)}</h3><button class="iconbtn" data-x aria-label="Close">${ic(I.x)}</button></div><div class="sh-bd">${body}</div></div>`
    void layer.offsetWidth
    layer.classList.add('on')
    const sh = layer.querySelector('.sheet')
    const down = (e) => { sheetDrag = { y: e.clientY, id: e.pointerId }; sh.style.transition = 'none'; try { e.currentTarget.setPointerCapture(e.pointerId) } catch {} }
    const move = (e) => { if (!sheetDrag || sheetDrag.id !== e.pointerId) return; sh.style.transform = `translateY(${Math.max(0, e.clientY - sheetDrag.y)}px)` }
    const up = (e) => { if (!sheetDrag) return; const dy = e.clientY - sheetDrag.y; sheetDrag = null; sh.style.transition = ''; sh.style.transform = ''; if (dy > 90) closeSheet() }
    for (const h of sh.querySelectorAll('.grip,.sh-hd')) { h.addEventListener('pointerdown', down); h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up) }
    if (onOpen) onOpen(sh)
  }
  function closeSheet() { layer.classList.remove('on'); later(() => { if (!layer.classList.contains('on')) layer.innerHTML = '' }, 340) }
  layer.addEventListener('click', (e) => { if (e.target.closest('[data-x]')) closeSheet() })

  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    const t = $('.toast')
    t.querySelector('span').textContent = msg
    t.classList.toggle('noact', !undo)
    undoFn = undo || null
    t.classList.add('on')
    clearTimeout(toastT)
    toastT = later(() => { t.classList.remove('on'); undoFn = null }, undo ? 4200 : 2200)
  }

  // ───────────────────────── store ─────────────────────────
  const strip = (s) => { const { id, ...rest } = s; return rest }
  const rid = () => { try { return crypto.randomUUID().slice(0, 8) } catch { return Math.random().toString(36).slice(2, 10) } }
  async function loadStore() {
    storeState = 'loading'; updSaved()
    try {
      const rows = await ctx.store.list()
      if (!alive) return
      const map = new Map((rows || []).map((r) => [r.key, r.value]))
      if (!map.has('meta')) {
        const f = factor()
        const samples = [
          { name: 'Bank savings', start: 5000 * f, monthly: 400 * f, rate: 4, years: 40, freq: 12, infl: 2.5, sample: true, at: Date.now() - 2000 },
          { name: 'Start at 35', start: 5000 * f, monthly: 400 * f, rate: 7, years: 30, freq: 12, infl: 2.5, sample: true, at: Date.now() - 1000 }
        ]
        try {
          for (const s of samples) { const k = 'plan:ex' + rid(); await ctx.store.put(k, s); map.set(k, s) }
          await ctx.store.put('meta', { seeded: true })
        } catch {}
      }
      saved = [...map].filter(([k, v]) => k.startsWith('plan:') && v && typeof v === 'object').map(([k, v]) => ({ id: k.slice(5), ...sanitize(v), sample: !!v.sample, at: Number(v.at) || 0 })).sort((a, b) => b.at - a.at)
      if (ghostId && !saved.some((s) => s.id === ghostId)) ghostId = null
      storeState = 'ok'
    } catch { if (!alive) return; storeState = 'error' }
    refresh({ animate: false })
  }
  function saveSheet() {
    openSheet('Save this plan', `<input class="nin" id="ci-name" type="text" maxlength="40" enterkeyhint="done" autocomplete="off" value="${esc(plan.name)}"><p class="sh-sum">${money(plan.start)} to start, ${money(plan.monthly)} a month at ${nfPct.format(plan.rate)}% for ${yr(plan.years)} → <b>${money(calc.bal[calc.M])}</b></p><button class="cta wide" data-act="do-save">${ic(I.save)}Save plan</button>`)
  }
  async function doSave() {
    const name = (layer.querySelector('#ci-name')?.value || '').trim() || 'My plan'
    const rec = { ...plan, name, at: Date.now() }
    const id = rid()
    try {
      await ctx.store.put('plan:' + id, rec)
      plan.name = name
      saved.unshift({ id, ...sanitize(rec), sample: false, at: rec.at })
      if (storeState !== 'ok') storeState = 'ok'
      closeSheet(); dirty(); updSaved(); toast('Plan saved')
      const pl = app.querySelector(`.pl[data-id="${id}"]`); if (pl) pl.classList.add('pop')
    } catch { toast('Couldn’t save. Try again.') }
  }
  async function delPlan(id) {
    const k = saved.findIndex((s) => s.id === id)
    if (k < 0) return
    const rec = saved[k]
    saved.splice(k, 1)
    const wasGhost = ghostId === id
    if (wasGhost) ghostId = null
    refresh({ animate: false })
    try { await ctx.store.delete('plan:' + id) } catch { saved.splice(k, 0, rec); if (wasGhost) ghostId = id; refresh({ animate: false }); toast('Couldn’t delete. Try again.'); return }
    toast(`Deleted “${rec.name}”`, async () => {
      try { await ctx.store.put('plan:' + id, { ...strip(rec) }); saved.splice(Math.min(k, saved.length), 0, rec); if (wasGhost) ghostId = id; persist(); refresh({ animate: false }) } catch { toast('Couldn’t restore.') }
    })
    persist()
  }
  async function clearExamples() {
    const prev = { ...plan }
    plan = { name: 'My plan', start: 0, monthly: 0, rate: 7, years: 30, freq: 12, infl: 2.5 }
    example = false
    const ex = saved.filter((s) => s.sample)
    saved = saved.filter((s) => !s.sample)
    if (ghostId && !saved.some((s) => s.id === ghostId)) ghostId = null
    updBanner(); persist(); refresh({})
    let gone = Promise.resolve()
    toast('Examples cleared', async () => {
      plan = prev; example = true
      await gone
      for (const s of ex) { try { await ctx.store.put('plan:' + s.id, strip(s)) } catch {} if (!saved.some((x) => x.id === s.id)) saved.push(s) }
      saved.sort((a, b) => b.at - a.at)
      updBanner(); persist(); refresh({})
    })
    gone = (async () => { for (const s of ex) { try { await ctx.store.delete('plan:' + s.id) } catch {} } })()
  }

  // ───────────────────────── actions ─────────────────────────
  app.addEventListener('click', async (e) => {
    const t = e.target.closest('button')
    if (!t || !app.contains(t) || layer.contains(t) && t.matches('[data-x]')) return
    const act = t.dataset.act
    if (act === 'blank') clearExamples()
    else if (act === 'save') { if (isEmpty()) { toast('Add an amount first'); $('#ci-start').focus(); return } saveSheet() }
    else if (act === 'do-save') doSave()
    else if (act === 'retry') loadStore()
    else if (act === 'real') { real = !real; persist(); refresh({}) }
    else if (act === 'years') { allYears = !allYears; persist(); updTable() }
    else if (act === 'undo') { const f = undoFn; undoFn = null; $('.toast').classList.remove('on'); if (f) f() }
    else if (act === 'cur') {
      openSheet('Currency', CURS.map(([c, n]) => `<button class="cur-row${c === cur ? ' on' : ''}" data-cur="${c}"><b>${c}</b><span>${n}</span></button>`).join(''))
    } else if (t.dataset.cur) {
      const old = factor(); cur = t.dataset.cur; fmtCache.clear()
      const f = factor() / old
      if (f !== 1) { plan.start = nice(plan.start * f); plan.monthly = nice(plan.monthly * f) }
      closeSheet(); persist(); refresh({})
    } else if (t.dataset.yr) { plan.years = clamp(plan.years + Number(t.dataset.yr), 1, 60); dirty(); refresh({}) }
    else if (t.dataset.rate) { plan.rate = Number(t.dataset.rate); dirty(); refresh({}) }
    else if (t.dataset.freq) { plan.freq = Number(t.dataset.freq); dirty(); refresh({}) }
    else if (t.dataset.infl) { plan.infl = clamp(Math.round((plan.infl + Number(t.dataset.infl)) * 10) / 10, 0, 20); persist(); refresh({ animate: false }) }
    else if (t.dataset.wi) {
      const k = t.dataset.wi, prev = { ...plan }
      if (k === 'sooner') plan.years = Math.min(60, plan.years + 5)
      else if (k === 'more') plan.monthly += 100 * factor()
      else if (k === 'rate') plan.rate = Math.round((plan.rate + 1) * 100) / 100
      else if (k === 'wait') plan.years = Math.max(1, plan.years - 5)
      dirty(); refresh({}); scroller.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
      toast(t.dataset.msg || 'Applied', () => { plan = prev; persist(); refresh({}) })
    } else if (t.dataset.sc) {
      const s = SCEN.find((x) => x.k === t.dataset.sc); if (!s) return
      const prev = { ...plan }
      plan = { ...fromScen(s), freq: plan.freq, infl: plan.infl }
      dirty(); refresh({}); scroller.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
      toast(`Loaded “${s.name}”`, () => { plan = prev; persist(); refresh({}) })
    } else if (t.dataset.load) {
      const s = saved.find((x) => x.id === t.dataset.load); if (!s) return
      const prev = { ...plan }
      plan = sanitize(s); if (ghostId === s.id) ghostId = null
      dirty(); refresh({}); scroller.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
      toast(`Loaded “${s.name}”`, () => { plan = prev; persist(); refresh({}) })
    } else if (t.dataset.ghost) {
      ghostId = ghostId === t.dataset.ghost ? null : t.dataset.ghost
      persist(); refresh({})
      if (ghostId) toast('Pinned on the chart')
    } else if (t.dataset.del) delPlan(t.dataset.del)
  })
  layer.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'ci-name') doSave() })

  // ───────────────────────── layout / theme / lifecycle ─────────────────────────
  let lastH = 0
  function layout() {
    const h = root.clientHeight || app.clientHeight
    const compact = h > 0 && h < 480
    app.classList.toggle('compact', compact)
    if (compact) {
      const hero = $('.hero').getBoundingClientRect().height || 90
      app.style.setProperty('--ch', Math.max(90, h - hero - 26) + 'px')
    }
    sizeRuler(); sizeCanvas()
    if (h !== lastH) { lastH = h; setRuler(plan.years) }
    draw(shown)
  }
  let ro = null
  try { ro = new ResizeObserver(() => { if (alive) layout() }); ro.observe(root); cleanups.push(() => ro.disconnect()) } catch { window.addEventListener('resize', layout); cleanups.push(() => window.removeEventListener('resize', layout)) }
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); draw(shown); updSaved() })
  const offPause = ctx.onPause?.(() => { if (raf) { cancelAnimationFrame(raf); raf = 0 } if (anim || heroT0) frame(performance.now() + 1e5); parts = [] })
  const offResume = ctx.onResume?.(() => { layout(); kick() })
  cleanups.push(() => { for (const f of [offTheme, offPause, offResume]) if (typeof f === 'function') f() })
  cleanups.push(() => { clearTimeout(persistT); clearTimeout(toastT); clearTimeout(rulerT); clearTimeout(scenT) })

  updBanner()
  layout()
  refresh({ animate: false })
  heroShown = 0
  setHero(calc.bal[calc.M], true)
  layout()
  // first await comes after the full UI (with skeleton saved list) is on screen
  await loadStore()
}
