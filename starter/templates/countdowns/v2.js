// nexow:mobile-ready
// Countdowns — days left until the events you care about. Each event has its own emoji and
// colour; the soonest one gets a live hero card (tap the number to switch days / weeks /
// hours / weekends), the rest sit on a "road ahead" timeline and in a grid of tiles.
//
// STORAGE (ctx.store, one key per event so two devices never clobber each other)
//   cd:<id> -> { id, title, date:'YYYY-MM-DD', time:'HH:MM'|null, emoji, color (palette key),
//                yearly (bool: birthdays, holidays — rolls to next year after the day),
//                start:'YYYY-MM-DD' (the day the wait began, for the progress bar),
//                created (ms), sample? (true on the first-run examples) }
//   meta    -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI prefs only: fmt (hero unit 0..3), pastOpen, party ({ id: day } so the
// "it's today" confetti fires once per event per day).
// Dates are LOCAL calendar days built with getFullYear/getMonth/getDate (DST safe).
// Nothing here touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('cdw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  let dead = false
  const later = (fn, ms) => { const t = setTimeout(() => { if (!dead) fn() }, ms); cleanups.push(() => clearTimeout(t)) }
  ctx.onCleanup(() => { dead = true; cleanups.forEach((f) => { try { f() } catch {} }) })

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
  // Event colours. `l` is the light-theme ink, `d` the dark-theme ink, `g` the gradient partner.
  const COLS = [
    { k: 'coral', n: 'Coral', l: '#ec4c4c', d: '#ff7a72', g: '#f59e0b' },
    { k: 'tangerine', n: 'Tangerine', l: '#ea7a0b', d: '#ffa94d', g: '#f43f5e' },
    { k: 'lime', n: 'Lime', l: '#4d9a12', d: '#a3e05a', g: '#0d9488' },
    { k: 'teal', n: 'Teal', l: '#0d9488', d: '#2dd4bf', g: '#2563eb' },
    { k: 'sky', n: 'Sky', l: '#1b84d8', d: '#60b6ff', g: '#6366f1' },
    { k: 'iris', n: 'Iris', l: '#5850ec', d: '#9a94ff', g: '#c026d3' },
    { k: 'grape', n: 'Grape', l: '#9333ea', d: '#c58cff', g: '#e11d74' },
    { k: 'magenta', n: 'Magenta', l: '#d61f69', d: '#ff6fae', g: '#f97316' }
  ]
  const COL = Object.fromEntries(COLS.map((c) => [c.k, c]))
  const EMOJI = ['🎂', '🎉', '🎄', '🎃', '🎆', '💍', '❤️', '👶', '✈️', '🏖️', '⛰️', '🏕️', '🚀', '💼', '🎓', '📚', '🏃', '⚽', '🎸', '🎟️', '🏡', '🐶', '🌱', '⭐']
  let dark = false
  const cc = (k) => { const c = COL[k] || COL.magenta; return dark ? c.d : c.l }
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#ff6fae' : '#d61f69'
    const bg = dark ? mix(bg0, '#3a0f26', 0.2) : mix(bg0, '#fde3ee', 0.5)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.06),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.47),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#5a1030', 0.1),
      '--swoff': dark ? mix(bg, tx, 0.26) : mix('#ffffff', '#5a1030', 0.16),
      '--ac': ac,
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.1),
      '--ac-ink': dark ? '#2a0716' : '#ffffff',
      '--save-ink': dark ? '#1a0a12' : '#ffffff',
      '--del': dark ? '#f87171' : '#dc2626',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(90,16,48,.05), 0 8px 24px rgba(90,16,48,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.58)' : 'rgba(40,8,24,.3)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y || 2000, (m || 1) - 1, d || 1) }
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || '')) && !isNaN(parseKey(k))
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayD = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()) }
  const dayDiff = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 864e5)
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtMedY = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  const fmtMon = new Intl.DateTimeFormat(LOC, { month: 'short' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    repeat: '<path d="M4 11V9a4 4 0 0 1 4-4h11"/><path d="M16 2l3 3-3 3"/><path d="M20 13v2a4 4 0 0 1-4 4H5"/><path d="M8 22l-3-3 3-3"/>',
    chev: '<path d="M8 10l4 4 4-4"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    clock: '<path d="M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z"/><path d="M12 7.5V12l3 2"/>',
    swap: '<path d="M7 4v16M3 8l4-4 4 4"/><path d="M17 20V4M13 16l4 4 4-4"/>',
    spark: '<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z"/>'
  }

  // ───────────────────────── event math ─────────────────────────
  // The next day an event happens on (today counts). Yearly events roll to next year once
  // the day has passed; Feb 29 falls on Feb 28 in common years.
  function onYear(k, y) {
    const d = parseKey(k), m = d.getMonth()
    let day = d.getDate()
    const last = new Date(y, m + 1, 0).getDate()
    if (day > last) day = last
    return keyOf(new Date(y, m, day))
  }
  function occ(ev, today) {
    if (!ev.yearly) return ev.date
    const y = parseKey(today).getFullYear()
    let k = onYear(ev.date, y)
    if (k < today) k = onYear(ev.date, y + 1)
    if (k < ev.date) k = ev.date // a yearly event set in the future starts on its own date
    return k
  }
  const targetMs = (k, time) => {
    const d = parseKey(k)
    const [h, m] = time ? time.split(':').map(Number) : [0, 0]
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h || 0, m || 0).getTime()
  }
  function info(ev, today) {
    const k = occ(ev, today)
    const days = dayDiff(today, k)
    let start = ev.start && validKey(ev.start) ? ev.start : keyOf(new Date(ev.created || Date.now()))
    if (ev.yearly) start = onYear(ev.date, parseKey(k).getFullYear() - 1) // a yearly wait runs from the last time it happened
    const span = dayDiff(start, k)
    const prog = days <= 0 ? 1 : span > 0 ? Math.max(0, Math.min(1, 1 - days / span)) : 0
    return { k, days, prog, ts: targetMs(k, ev.time) }
  }
  // Saturdays strictly between today and the event day = weekends you still have to live through.
  function weekendsUntil(today, k) {
    const a = parseKey(today), n = dayDiff(today, k)
    if (n <= 1) return 0
    const first = (6 - a.getDay() + 7) % 7 || 7 // days to the next Saturday
    return first >= n ? 0 : Math.floor((n - 1 - first) / 7) + 1
  }
  const fmtShort = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtShortY = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', year: 'numeric' })
  // `tight` (tiles): drop the weekday when a time follows, so "Dec 21 · 2:00 PM" fits a half-width tile.
  const dateLabel = (k, time, today, tight) => {
    const d = parseKey(k), same = d.getFullYear() === parseKey(today).getFullYear()
    const f = tight && time ? (same ? fmtShort : fmtShortY) : same ? fmtMed : fmtMedY
    return f.format(d) + (time ? ' · ' + fmtTime.format(new Date(targetMs(k, time))) : '')
  }
  const relWord = (days) => days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : days > 0 ? `in ${plural(days, 'day', 'days')}` : `${plural(-days, 'day', 'days')} ago`

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'cd-app'
  app.innerHTML = `
<style>
#root.cdw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.cdw>#cd-app{overflow:hidden!important;min-height:0}
#cd-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#cd-app *{box-sizing:border-box}
#root #cd-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent}
#root #cd-app svg{max-height:none!important}
#root #cd-app h1,#root #cd-app h2,#root #cd-app p,#root #cd-app label{overflow-wrap:normal}
#cd-app .ic{width:20px;height:20px;flex:none}
#cd-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#cd-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#cd-app .hd .t{flex:1;min-width:0}
#cd-app .eyebrow{font-size:13px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cd-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cd-app .sub{margin-top:5px;color:var(--mu);font-size:14px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #cd-app .new{width:48px;height:48px;border-radius:24px;flex:none;display:grid;place-items:center;background:var(--ac);color:var(--ac-ink);box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 38%,transparent);margin-bottom:2px}
#cd-app .new .ic{width:24px;height:24px}
#root #cd-app :is(.new,.hero,.tile,.pill,.cta,.preset,.past,.sec,.qd,.sw,.em,.save,.del,.iconbtn,.pin,.mi):active{transform:scale(.96)}
/* hero */
#root #cd-app .hero{position:relative;display:block;width:100%;margin-top:16px;padding:18px 18px 16px;border-radius:26px;color:#fff;text-align:left;overflow:hidden;
  background:linear-gradient(140deg,var(--c1),var(--c2));box-shadow:0 14px 34px color-mix(in srgb,var(--c1) 34%,transparent);animation:cd-in .5s both;transition:transform .15s}
#cd-app .hero::after{content:"";position:absolute;right:-60px;top:-70px;width:220px;height:220px;border-radius:50%;background:radial-gradient(circle,rgba(255,255,255,.28),rgba(255,255,255,0) 68%);pointer-events:none}
#cd-app .hero .top{display:flex;align-items:flex-start;gap:12px}
#cd-app .hero .tt{flex:1;min-width:0}
#cd-app .hero .lab{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;opacity:.85;white-space:nowrap}
#cd-app .hero .name{margin-top:3px;font-size:22px;font-weight:800;letter-spacing:-.015em;line-height:1.15;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
#cd-app .hero .moji{flex:none;width:64px;height:64px;border-radius:22px;display:grid;place-items:center;font-size:38px;line-height:1;background:rgba(255,255,255,.2);box-shadow:inset 0 0 0 1px rgba(255,255,255,.25)}
#cd-app .hero .num{display:flex;align-items:baseline;gap:10px;margin-top:10px;cursor:pointer;width:max-content;max-width:100%!important}
#cd-app .hero .num b{font-size:76px;line-height:.95;font-weight:850;letter-spacing:-.045em;text-shadow:0 2px 14px rgba(0,0,0,.12)}
#cd-app .hero .num span{display:flex;flex-direction:column;font-size:17px;font-weight:750;line-height:1.15;white-space:nowrap}
#cd-app .hero .num span small{font-size:12.5px;font-weight:650;opacity:.82;display:flex;align-items:center;gap:4px}
#cd-app .hero .num span small .ic{width:13px;height:13px}
#cd-app .hero .num.flip b{animation:cd-flip .38s cubic-bezier(.2,.8,.2,1)}
#cd-app .tick{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:14px}
#cd-app .tick div{border-radius:14px;background:rgba(255,255,255,.18);padding:7px 0 6px;text-align:center;min-width:0}
#cd-app .tick b{display:block;font-size:20px;font-weight:800;letter-spacing:-.01em;line-height:1.1}
#cd-app .tick small{display:block;font-size:11px;font-weight:700;opacity:.8;text-transform:uppercase;letter-spacing:.06em}
#cd-app .hero .foot{display:flex;align-items:center;gap:10px;margin-top:14px;font-size:13px;font-weight:650}
#cd-app .hero .foot .when{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.92}
#cd-app .hero .bar{height:6px;border-radius:3px;background:rgba(255,255,255,.25);margin-top:8px;overflow:hidden}
#cd-app .hero .bar i{display:block;height:100%;border-radius:3px;background:#fff;transition:width .8s cubic-bezier(.2,.8,.2,1)}
#cd-app .hero.today .num b{font-size:58px}
#cd-app .chip{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:11px;font-size:11.5px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;white-space:nowrap;background:rgba(255,255,255,.22)}
/* road ahead */
#cd-app .road{margin-top:14px;padding:12px 14px 10px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:cd-in .5s .05s both}
#cd-app .road .rh{display:flex;justify-content:space-between;align-items:center;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#cd-app .road .rh em{font-style:normal;letter-spacing:0;text-transform:none;font-weight:600}
#cd-app .track{position:relative;height:112px;margin:4px 6px 0}
#cd-app .track .ln{position:absolute;left:0;right:0;top:82px;height:4px;border-radius:2px;background:linear-gradient(90deg,var(--ac),color-mix(in srgb,var(--ac) 8%,var(--sf2)))}
#cd-app .track .now{position:absolute;left:-5px;top:77px;width:14px;height:14px;border-radius:50%;background:var(--ac);box-shadow:0 0 0 4px var(--ac-soft)}
#root #cd-app .track .pin{position:absolute;width:34px;height:34px;margin-left:-17px;border-radius:12px;display:grid;place-items:center;font-size:19px;line-height:1;background:var(--pc);box-shadow:0 3px 10px color-mix(in srgb,var(--pc) 40%,transparent);transition:transform .15s}
#cd-app .track .pin::after{content:"";position:absolute;left:50%;width:2px;margin-left:-1px;background:var(--pc);opacity:.55}
#cd-app .track .pin.r0{top:38px}
#cd-app .track .pin.r0::after{top:34px;height:11px}
#cd-app .track .pin.r1{top:0}
#cd-app .track .pin.r1::after{top:34px;height:49px}
#cd-app .track .tk{position:absolute;top:93px;font-size:11px;font-weight:700;color:var(--mu);transform:translateX(-50%);white-space:nowrap}
#cd-app .track .tk::before{content:"";position:absolute;left:50%;top:-8px;width:1.5px;height:5px;background:var(--hair)}
#cd-app .track .tk.first{transform:none}
#cd-app .track .tk.first::before{display:none}
/* sections + tiles */
#root #cd-app .sec{display:flex;align-items:center;gap:8px;width:100%;margin:22px 0 10px;padding:4px;height:32px;font-size:13px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);text-align:left}
#cd-app .sec .n{display:inline-grid;place-items:center;min-width:22px;height:20px;padding:0 6px;border-radius:10px;background:var(--sf2);color:var(--tx);font-size:12px;letter-spacing:0}
#cd-app .sec .grow{flex:1}
#cd-app .sec .ic{width:18px;height:18px;transition:transform .25s}
#cd-app .sec.closed .ic{transform:rotate(-90deg)}
#root #cd-app .sec.static{cursor:default}
#root #cd-app .sec.static:active{transform:none}
#cd-app .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#root #cd-app .tile{position:relative;display:flex;flex-direction:column;align-items:stretch;min-height:168px;padding:14px 14px 12px;border-radius:22px;text-align:left;white-space:normal;overflow:hidden;
  background:linear-gradient(160deg,color-mix(in srgb,var(--pc) var(--tint),var(--sf)) 0%,var(--sf) 72%);border:var(--border);box-shadow:var(--shadow);animation:cd-in .45s both;transition:transform .15s}
#cd-app .tile .tr{display:flex;align-items:center;justify-content:space-between;gap:6px}
#cd-app .tile .mj{font-size:30px;line-height:1}
#cd-app .tile .ex{font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--pc);background:color-mix(in srgb,var(--pc) 14%,transparent);height:20px;line-height:20px;padding:0 7px;border-radius:10px;white-space:nowrap}
#cd-app .tile .dn{display:flex;align-items:baseline;gap:5px;margin-top:12px;color:var(--pc)}
#cd-app .tile .dn b{font-size:38px;line-height:1;font-weight:850;letter-spacing:-.04em}
#cd-app .tile .dn span{font-size:13.5px;font-weight:750}
#cd-app .tile .tl{margin-top:6px;font-size:15px;font-weight:700;line-height:1.25;color:var(--tx);overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
#cd-app .tile .dt{margin-top:auto;padding-top:8px;font-size:12px;font-weight:600;color:var(--mu);display:flex;align-items:center;gap:4px;white-space:nowrap;overflow:hidden}
#cd-app .tile .dt .ic{width:12px;height:12px;flex:none}
#cd-app .tile .dt span{min-width:0;overflow:hidden;text-overflow:ellipsis}
#cd-app .tile .pb{height:4px;border-radius:2px;margin-top:8px;background:color-mix(in srgb,var(--pc) 14%,var(--sf2));overflow:hidden}
#cd-app .tile .pb i{display:block;height:100%;border-radius:2px;background:var(--pc)}
#cd-app .tile.today .dn b{font-size:30px}
#cd-app .banner{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:14px;font-weight:600;animation:cd-in .45s both}
#cd-app .banner .ic{color:var(--ac);width:18px;height:18px}
#cd-app .banner .bt{flex:1;min-width:0;line-height:1.3}
#cd-app .banner .bt small{display:block;color:var(--mu);font-size:12.5px;font-weight:500;margin-top:1px}
#root #cd-app .pill{height:34px;padding:0 13px;border-radius:17px;background:var(--sf);color:var(--ac);font-size:13.5px;font-weight:750;border:var(--border);box-shadow:var(--shadow)}
#cd-app .plist{display:flex;flex-direction:column;gap:8px}
#root #cd-app .past{display:flex;align-items:center;gap:12px;width:100%;min-height:58px;padding:8px 14px 8px 10px;border-radius:18px;background:var(--sf);border:var(--border);text-align:left;animation:cd-in .4s both}
#cd-app .past .pm{width:40px;height:40px;border-radius:13px;display:grid;place-items:center;font-size:21px;flex:none;background:color-mix(in srgb,var(--pc) 15%,transparent)}
#cd-app .past .pt{flex:1;min-width:0}
#cd-app .past .pt b{display:block;font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cd-app .past .pt small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cd-app .past .ago{font-size:14px;font-weight:800;color:var(--pc);white-space:nowrap}
/* empty / error / skeleton */
#cd-app .empty{margin-top:18px;padding:26px 20px 22px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;animation:cd-in .5s both}
#cd-app .empty .art{position:relative;width:132px;height:104px;margin:0 auto 12px}
#cd-app .empty .art .cal{position:absolute;left:18px;top:8px;width:96px;height:88px;border-radius:22px;background:var(--sf2);border:2px solid var(--hair);overflow:hidden}
#cd-app .empty .art .cal::before{content:"";position:absolute;left:0;right:0;top:0;height:24px;background:var(--ac)}
#cd-app .empty .art .cal b{position:absolute;left:0;right:0;top:30px;text-align:center;font-size:40px;font-weight:850;letter-spacing:-.04em;color:var(--ac);line-height:1}
#cd-app .empty .art i{position:absolute;font-style:normal;font-size:28px;animation:cd-bob 3s ease-in-out infinite}
#cd-app .empty h2{margin:0;font-size:21px;font-weight:800;letter-spacing:-.01em}
#cd-app .empty p{margin:6px 0 16px;color:var(--mu);font-size:14.5px}
#root #cd-app .cta{height:50px;padding:0 24px;border-radius:25px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16px;display:inline-flex;align-items:center;gap:8px;box-shadow:0 6px 18px color-mix(in srgb,var(--ac) 35%,transparent)}
#cd-app .presets{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:16px}
#root #cd-app .preset{height:40px;padding:0 14px;border-radius:20px;background:var(--sf2);font-size:14.5px;font-weight:650;display:inline-flex;align-items:center;gap:6px}
#cd-app .hint{margin:16px 4px 0;text-align:center;font-size:12.5px;color:var(--mu)}
#cd-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:cd-sh 1.2s linear infinite;border-radius:18px}
#cd-app .err{margin-top:30px;padding:24px;text-align:center;background:var(--sf);border-radius:24px;border:var(--border);box-shadow:var(--shadow)}
#cd-app .err b{display:block;font-size:18px}
#cd-app .err p{color:var(--mu);margin:6px 0 16px}
/* sheet */
#cd-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #cd-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#cd-app .layer.show{display:block}
#cd-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#cd-app .layer.open .scrim{opacity:1}
#root #cd-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:92%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#root #cd-app .layer.open .panel{transform:translateY(0)}
#root #cd-app .panel.drag{transition:none}
#cd-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#cd-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#cd-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain;min-height:0}
#cd-app .shd{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}
#cd-app .shd b{font-size:19px;font-weight:800}
#root #cd-app .iconbtn{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;color:var(--mu);background:var(--sf2)}
#cd-app .prev{display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:20px;color:#fff;background:linear-gradient(140deg,var(--c1),var(--c2));transition:background .3s}
#cd-app .prev .pmj{font-size:30px;line-height:1;width:46px;height:46px;border-radius:15px;display:grid;place-items:center;background:rgba(255,255,255,.2);flex:none}
#cd-app .prev .pv{flex:1;min-width:0}
#cd-app .prev .pv b{display:block;font-size:17px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cd-app .prev .pv small{display:block;font-size:13px;font-weight:650;opacity:.88;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cd-app .prev .pd{font-size:30px;font-weight:850;letter-spacing:-.03em;white-space:nowrap}
#cd-app .lbl{display:block;margin:16px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#root #cd-app .fld{width:100%;height:50px;min-height:0;border:1.5px solid var(--hair);border-radius:16px;padding:0 14px;background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:600;outline:0;user-select:text;-webkit-user-select:text;-webkit-appearance:none;appearance:none;display:block}
#root #cd-app .fld:focus{border-color:var(--ac);box-shadow:0 0 0 4px var(--ac-soft)}
#cd-app .fld::placeholder{color:var(--mu);opacity:.8}
#cd-app .row2{display:flex;gap:8px}
#cd-app .row2 .fld{flex:1;min-width:0}
#cd-app .qds{display:flex;gap:6px;margin-top:8px;overflow-x:auto;scrollbar-width:none;padding-bottom:2px;padding-right:18px;-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 28px),transparent)}
#cd-app .qds::-webkit-scrollbar{display:none}
#root #cd-app .qd{height:34px;padding:0 12px;border-radius:17px;background:var(--sf2);font-size:13.5px;font-weight:700;color:var(--tx);flex:none}
#cd-app .tgl{display:flex;align-items:center;gap:12px;min-height:50px;padding:0 4px}
#cd-app .tgl .tg{flex:1;min-width:0;font-size:15.5px;font-weight:650}
#cd-app .tgl .tg small{display:block;font-size:12.5px;color:var(--mu);font-weight:500}
#root #cd-app .sw{position:relative;width:52px;height:32px;border-radius:16px;background:var(--swoff);flex:none;transition:background .2s}
#cd-app .sw::after{content:"";position:absolute;left:3px;top:3px;width:26px;height:26px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25);transition:transform .22s cubic-bezier(.3,1.4,.5,1)}
#root #cd-app .sw.on{background:var(--pcur)}
#cd-app .sw.on::after{transform:translateX(20px)}
#cd-app .sws{display:grid;grid-template-columns:repeat(8,1fr);gap:6px}
#root #cd-app .sws button{height:40px;border-radius:14px;background:var(--pc);position:relative}
#cd-app .sws button.on::after{content:"";position:absolute;inset:-4px;border-radius:17px;border:2.5px solid var(--pc)}
#cd-app .ems{display:grid;grid-template-columns:repeat(8,1fr);gap:4px}
#root #cd-app .em{height:42px;border-radius:13px;font-size:23px;line-height:1;display:grid;place-items:center}
#root #cd-app .em.on{background:color-mix(in srgb,var(--pcur) 18%,transparent);box-shadow:inset 0 0 0 2px var(--pcur)}
#cd-app .sact{position:sticky;bottom:0;z-index:2;display:flex;gap:10px;margin-top:6px;padding:10px 0 4px;background:var(--sf);box-shadow:-18px 0 0 var(--sf),18px 0 0 var(--sf)}
#cd-app .sact::before{content:"";position:absolute;left:0;right:0;top:-18px;height:18px;background:linear-gradient(180deg,transparent,var(--sf));pointer-events:none}
#root #cd-app .del{height:52px;padding:0 18px;border-radius:26px;color:var(--del);background:color-mix(in srgb,var(--del) 11%,transparent);font-weight:750;font-size:15px;display:flex;align-items:center;gap:6px}
#root #cd-app .save{flex:1;height:52px;border-radius:26px;background:var(--pcur);color:var(--save-ink);font-weight:800;font-size:16.5px;transition:opacity .2s,background .3s}
#root #cd-app .save[disabled]{opacity:.45}
#cd-app .serr{min-height:18px;margin-top:10px;font-size:13px;color:var(--del);text-align:center;font-weight:600}
/* toast + fx */
#root #cd-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:#1d1219;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#cd-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#cd-app .toast span{min-width:0;overflow:hidden;text-overflow:ellipsis}
#root #cd-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ff9cc6;font-weight:750}
#cd-app .toast.noact button{display:none}
#root #cd-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#cd-app.compact .scroll{padding:10px 12px 12px}
#root #cd-app.compact .road,#root #cd-app.compact .banner,#root #cd-app.compact .hint,#root #cd-app.compact .sec,#root #cd-app.compact .plist,#cd-app.compact .sub,#cd-app.compact .tick,#cd-app.compact .presets{display:none}
#cd-app.compact h1{font-size:22px}
#cd-app.compact .eyebrow{font-size:11px}
#root #cd-app.compact .new{width:40px;height:40px}
#cd-app.compact .hd{padding:0}
#root #cd-app.compact .hero{margin-top:10px;padding:14px 14px 12px;border-radius:22px}
#cd-app.compact .hero .moji{width:44px;height:44px;font-size:26px;border-radius:15px}
#cd-app.compact .hero .name{font-size:17px;-webkit-line-clamp:1}
#cd-app.compact .hero .num{margin-top:0}
#cd-app.compact .hero .num b{font-size:50px}
#cd-app.compact .hero .foot{margin-top:6px}
#cd-app .mini{display:flex;gap:6px;margin-top:10px;overflow:hidden;padding:2px 0 4px;-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 24px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 24px),transparent)}
#root #cd-app .mi{flex:none;height:36px;padding:0 11px 0 8px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);display:inline-flex;align-items:center;gap:0;font-size:12.5px;font-weight:700;color:var(--mu)}
#cd-app .mi span{font-size:17px;line-height:1;margin-right:5px}
#cd-app .mi b{color:var(--pc);font-size:15px;font-weight:850;letter-spacing:-.02em}
#cd-app.compact .hero .num span small{display:none}
#cd-app.compact .hero .bar{margin-top:6px}
#root #cd-app.compact .tile{min-height:0;padding:10px 12px}
#cd-app.compact .tile .mj{font-size:22px}
#cd-app.compact .tile .dn{margin-top:4px}
#cd-app.compact .tile .dn b{font-size:28px}
#cd-app.compact .tile .dt,#cd-app.compact .tile .pb,#cd-app.compact .tile .ex{display:none}
#cd-app.compact .tile .tl{-webkit-line-clamp:1;font-size:14px;margin-top:2px}
#cd-app.compact .empty{margin-top:10px;padding:14px}
#cd-app.compact .empty .art,#cd-app.compact .empty p{display:none}
@keyframes cd-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes cd-flip{0%{opacity:0;transform:translateY(14px) scale(.92)}100%{opacity:1;transform:none}}
@keyframes cd-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes cd-bob{0%,100%{transform:translateY(0) rotate(-6deg)}50%{transform:translateY(-6px) rotate(6deg)}}
@media (prefers-reduced-motion:reduce){#cd-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Countdown"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520) }
  sizeCheck()
  try { const ro = new ResizeObserver(() => { const was = app.classList.contains('compact'); sizeCheck(); if (was !== app.classList.contains('compact') && loaded) renderAll(false) }); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:150px;height:12px;border-radius:6px"></div><div class="sk" style="width:200px;height:34px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:140px;height:12px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:48px;height:48px;border-radius:50%"></div></div>
<div class="sk" style="height:250px;margin-top:16px;border-radius:26px"></div>
<div class="sk" style="height:120px;margin-top:14px;border-radius:22px"></div>
<div class="grid" style="margin-top:22px">${'<div class="sk" style="height:168px;border-radius:22px"></div>'.repeat(2)}</div>`

  // ───────────────────────── one rAF loop (confetti + number tweens) ─────────────────────────
  const fx = new Set()
  let raf = 0
  function loop(now) {
    for (const t of [...fx]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { fx.delete(t); try { t.end?.() } catch {} }
    }
    raf = fx.size && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && fx.size && !ctx.paused) raf = requestAnimationFrame(loop) }
  const stopFx = () => { cancelAnimationFrame(raf); raf = 0; for (const t of fx) { try { t.end?.() } catch {} } fx.clear() }
  cleanups.push(() => stopFx())

  function tweenNum(el, to) {
    if (!el) return
    if (reduced || to < 3) { el.textContent = nf.format(to); return }
    let t0 = 0
    fx.add({ step(now) { if (!t0) t0 = now; const p = Math.min(1, (now - t0) / 700); el.textContent = nf.format(Math.round(to * (1 - Math.pow(1 - p, 3)))); return p < 1 }, end() { el.textContent = nf.format(to) } })
    kick()
  }
  let fxCanvas = null
  function confetti(x, y, big, colors) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = H * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = colors && colors.length ? colors : COLS.map((c) => cc(c.k))
    const N = big ? 120 : 40
    const ps = Array.from({ length: N }, () => {
      const a = big ? Math.random() * Math.PI * 2 : -Math.PI / 2 + (Math.random() - 0.5) * 2.2
      const v = (big ? 4 : 3) + Math.random() * (big ? 7 : 5)
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (big ? 3 : 2), r: 3 + Math.random() * 4, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: pal[(Math.random() * pal.length) | 0], life: 1, sq: Math.random() < 0.5 }
    })
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(2.2, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vy += 0.22 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= 0.009 * dt
          if (p.y > H + 20) p.life = 0
          if (p.life <= 0) continue
          alive++
          g.save(); g.globalAlpha = Math.min(1, p.life * 1.6); g.translate(p.x, p.y); g.rotate(p.rot); g.fillStyle = p.c
          if (p.sq) g.fillRect(-p.r, -p.r * 0.45, p.r * 2, p.r * 0.9); else { g.beginPath(); g.arc(0, 0, p.r * 0.7, 0, 6.283); g.fill() }
          g.restore()
        }
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, H) }
    })
    kick()
  }

  // ───────────────────────── state ─────────────────────────
  const events = new Map()
  let loaded = false
  let today = keyOf(todayD())
  const st = ctx.state || {}
  let fmtPref = [0, 1, 2, 3].includes(st.fmt) ? st.fmt : 0
  let pastOpen = st.pastOpen !== false
  let party = st.party && typeof st.party === 'object' ? st.party : {}
  const save = (patch) => { try { ctx.setState?.(patch) } catch {} }

  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    toastEl.classList.toggle('noact', !undo)
    toastEl._undo = undo || null
    toastEl.classList.add('on')
    clearTimeout(toastEl._t)
    toastEl._t = setTimeout(() => { toastEl.classList.remove('on'); toastEl._undo = null }, undo ? 5000 : 3200)
  }
  cleanups.push(() => clearTimeout(toastEl._t))
  toastEl.querySelector('button').addEventListener('click', () => { const u = toastEl._undo; toastEl._undo = null; toastEl.classList.remove('on'); if (u) u() })

  const put = (ev) => Promise.resolve().then(() => ctx.store.put('cd:' + ev.id, ev)).catch(() => toast('Couldn’t save — check your connection'))
  const del = (id) => Promise.resolve().then(() => ctx.store.delete('cd:' + id)).catch(() => toast('Couldn’t delete — check your connection'))

  function sanitize(v) {
    if (!v || typeof v !== 'object' || !v.id || !validKey(v.date)) return null
    return {
      id: String(v.id), title: String(v.title || 'Untitled').slice(0, 80), date: v.date,
      time: /^\d{2}:\d{2}$/.test(v.time || '') ? v.time : null,
      emoji: typeof v.emoji === 'string' && v.emoji ? v.emoji.slice(0, 8) : '⭐',
      color: COL[v.color] ? v.color : 'magenta', yearly: !!v.yearly,
      start: validKey(v.start) ? v.start : null, created: Number(v.created) || Date.now(), sample: !!v.sample
    }
  }

  function samples() {
    const T = parseKey(today), y = T.getFullYear()
    const off = (n) => keyOf(addDays(T, n))
    const mk = (o) => ({ id: 'ex-' + uid(), time: null, yearly: false, created: Date.now(), sample: true, ...o })
    const hal = onYear(`${y}-10-31`, y) >= today ? `${y}-10-31` : `${y + 1}-10-31`
    return [
      mk({ title: 'Product launch', emoji: '🚀', color: 'iris', date: off(5), time: '09:00', start: off(-38) }),
      mk({ title: 'Halloween', emoji: '🎃', color: 'tangerine', date: `${y - 1}-10-31`, yearly: true, start: null, created: T.getTime() - 400 * 864e5, _k: hal }),
      mk({ title: 'Mom’s birthday', emoji: '🎂', color: 'magenta', date: keyOf(new Date(1962, parseKey(off(19)).getMonth(), parseKey(off(19)).getDate())), yearly: true }),
      mk({ title: 'Trip to Lisbon', emoji: '✈️', color: 'sky', date: off(46), start: off(-30) }),
      mk({ title: 'New Year’s Eve', emoji: '🎆', color: 'grape', date: `${y - 1}-12-31`, yearly: true }),
      mk({ title: 'Half marathon', emoji: '🏃', color: 'lime', date: off(112), start: off(-60) }),
      mk({ title: 'Started yoga', emoji: '🌱', color: 'teal', date: off(-23), start: off(-23) })
    ].map(({ _k, ...e }) => e)
  }

  // ───────────────────────── load ─────────────────────────
  async function load() {
    scroller.querySelector('.err')?.remove()
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    events.clear()
    let seeded = false
    for (const r of rows || []) {
      if (r?.key === 'meta') { seeded = !!r.value?.seeded; continue }
      if (!String(r?.key || '').startsWith('cd:')) continue
      const ev = sanitize(r.value)
      if (ev) events.set(ev.id, ev)
    }
    if (!seeded && !events.size) {
      for (const ev of samples()) { events.set(ev.id, ev); put(ev) }
      Promise.resolve().then(() => ctx.store.put('meta', { seeded: true })).catch(() => {})
    } else if (!seeded) Promise.resolve().then(() => ctx.store.put('meta', { seeded: true })).catch(() => {})
    loaded = true
    renderAll(true)
    startTick()
  }
  function showError(e) {
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(todayD()))}</div><h1>Countdowns</h1></div></div>
<div class="err"><b>Couldn’t load your countdowns</b><p>${esc(e?.message || 'Something went wrong.')}</p><button class="cta" data-act="retry">Retry</button></div>`
  }

  // ───────────────────────── render ─────────────────────────
  // Units that say something for this wait: weeks and weekends only once there is at least one.
  const unitsFor = (i) => [0, 2].concat(i.days >= 7 ? [1] : [], weekendsUntil(today, i.k) >= 1 ? [3] : []).sort()
  function heroNumber(i, ev) {
    const d = i.days
    const fmt = unitsFor(i).includes(fmtPref) ? fmtPref : 0
    if (fmt === 1) { const w = Math.floor(d / 7), r = d % 7; return { n: w, unit: w === 1 ? 'week' : 'weeks', extra: r ? `+ ${plural(r, 'day', 'days')}` : 'on the dot' } }
    if (fmt === 2) { const h = Math.max(0, Math.floor((i.ts - Date.now()) / 36e5)); return { n: h, unit: h === 1 ? 'hour' : 'hours', extra: 'to go' } }
    if (fmt === 3) { const w = weekendsUntil(today, i.k); return { n: w, unit: w === 1 ? 'weekend' : 'weekends', extra: 'left to enjoy' } }
    return { n: d, unit: d === 1 ? 'day' : 'days', extra: d === 1 ? 'tomorrow' : 'to go' }
  }
  function grad(k) { const c = COL[k] || COL.magenta; return dark ? [mix(c.l, '#000000', 0.08), mix(c.g, '#000000', 0.25)] : [c.l, mix(c.g, c.l, 0.35)] }

  function ordered() {
    const up = [], past = []
    for (const ev of events.values()) { const i = info(ev, today); (i.days >= 0 ? up : past).push({ ev, i }) }
    up.sort((a, b) => a.i.ts - b.i.ts || a.ev.title.localeCompare(b.ev.title))
    past.sort((a, b) => b.i.days - a.i.days)
    return { up, past }
  }

  function heroHTML(h) {
    const { ev, i } = h
    const [c1, c2] = grad(ev.color)
    const isToday = i.days === 0
    const hn = heroNumber(i, ev)
    return `<button class="hero${isToday ? ' today' : ''}" data-edit="${esc(ev.id)}" style="--c1:${c1};--c2:${c2}" aria-label="${esc(ev.title)}, ${esc(relWord(i.days))}">
  <div class="top"><div class="tt"><div class="lab">${isToday ? 'It’s happening' : 'Next up'}${ev.sample ? ' · <span class="chip">Example</span>' : ''}</div><div class="name">${esc(ev.title)}</div></div><div class="moji">${esc(ev.emoji)}</div></div>
  ${isToday
    ? `<div class="num"><b>Today!</b></div>`
    : `<div class="num" data-act="unit" role="button" aria-label="Switch unit"><b data-hn>${nf.format(hn.n)}</b><span>${esc(hn.unit)}<small>${ic(I.swap)}${esc(hn.extra)}</small></span></div>`}
  ${i.ts > Date.now() ? `<div class="tick" data-tick>${['days', 'hrs', 'min', 'sec'].map((l) => `<div><b>00</b><small>${l}</small></div>`).join('')}</div>` : ''}
  <div class="foot"><span class="when">${esc(dateLabel(i.k, ev.time, today))}${ev.yearly ? ' · every year' : ''}</span><span>${Math.round(i.prog * 100)}% of the wait</span></div>
  <div class="bar"><i style="width:${(i.prog * 100).toFixed(1)}%"></i></div>
</button>`
  }

  function roadHTML(up) {
    up = up.filter((x) => x.i.days > 0)
    if (up.length < 2) return ''
    const far = up[up.length - 1].i.days
    const span = Math.max(30, Math.min(400, far))
    const pos = (d) => Math.sqrt(Math.min(d, span) / span) // 0..1, near events get more room
    const W = Math.max(200, (scroller.clientWidth || 390) - 32 - 28 - 12)
    const rows = [-1e9, -1e9]
    const pins = up.map(({ ev, i }) => {
      const x = Math.max(17, Math.min(W - 17, pos(i.days) * W))
      const r = x - rows[0] >= 38 ? 0 : x - rows[1] >= 38 ? 1 : 0
      rows[r] = x
      return `<button class="pin r${r}" data-edit="${esc(ev.id)}" style="left:${x.toFixed(1)}px;--pc:${cc(ev.color)}" aria-label="${esc(ev.title)}">${esc(ev.emoji)}</button>`
    })
    // month ticks
    const ticks = ['<span class="tk first" style="left:-2px">Today</span>']
    let lastX = 34
    const T = parseKey(today)
    for (let m = 1; m <= 14; m++) {
      const d = new Date(T.getFullYear(), T.getMonth() + m, 1)
      const dd = dayDiff(today, keyOf(d))
      if (dd > span) break
      const x = pos(dd) * W
      if (x - lastX < 30 || x > W - 10) continue
      lastX = x
      ticks.push(`<span class="tk" style="left:${x.toFixed(1)}px">${esc(fmtMon.format(d))}</span>`)
    }
    return `<div class="road"><div class="rh"><span>The road ahead</span><em>${far > span ? `next ${nf.format(span)} days` : `${plural(far, 'day', 'days')} out`}</em></div>
<div class="track"><div class="ln"></div><div class="now"></div>${ticks.join('')}${pins.join('')}</div></div>`
  }

  function tileHTML({ ev, i }, n) {
    const isToday = i.days === 0
    const tint = dark ? '22%' : '16%'
    return `<button class="tile${isToday ? ' today' : ''}" data-edit="${esc(ev.id)}" style="--pc:${cc(ev.color)};--tint:${tint};animation-delay:${Math.min(n, 8) * 40}ms" aria-label="${esc(ev.title)}, ${esc(relWord(i.days))}">
  <div class="tr"><span class="mj">${esc(ev.emoji)}</span>${ev.sample ? '<span class="ex">Example</span>' : ''}</div>
  <div class="dn">${isToday ? '<b>Today</b>' : `<b>${nf.format(i.days)}</b><span>${i.days === 1 ? 'day' : 'days'}</span>`}</div>
  <div class="tl">${esc(ev.title)}</div>
  <div class="dt">${ev.yearly ? ic(I.repeat) : ''}<span>${esc(dateLabel(i.k, ev.time, today, true))}</span></div>
  <div class="pb"><i style="width:${(i.prog * 100).toFixed(1)}%"></i></div>
</button>`
  }

  function pastHTML({ ev, i }, n) {
    return `<button class="past" data-edit="${esc(ev.id)}" style="--pc:${cc(ev.color)};animation-delay:${Math.min(n, 8) * 40}ms">
  <span class="pm">${esc(ev.emoji)}</span><span class="pt"><b>${esc(ev.title)}</b><small>${esc(dateLabel(i.k, ev.time, today))}${ev.sample ? ' · Example' : ''}</small></span><span class="ago">${esc(relWord(i.days))}</span></button>`
  }

  function emptyHTML() {
    return `<div class="empty"><div class="art"><div class="cal"><b>12</b></div><i style="left:0;top:46px">🎉</i><i style="right:0;top:6px;animation-delay:-1.5s">✈️</i></div>
<h2>Count down to anything</h2><p>Trips, birthdays, launches, the weekend.<br>Add one and watch the days melt away.</p>
<button class="cta" data-act="new">${ic(I.plus)}New countdown</button>
<div class="presets">
  <button class="preset" data-preset="xmas">🎄 Christmas</button>
  <button class="preset" data-preset="ny">🎆 New Year</button>
  <button class="preset" data-preset="trip">🏖️ Vacation</button>
  <button class="preset" data-preset="bday">🎂 Birthday</button>
  <button class="preset" data-act="examples">${ic(I.spark)} Try examples</button>
</div></div><p class="hint">Christmas and New Year are added in one tap.</p>`
  }

  function renderAll(anim) {
    if (!loaded) return
    const keepScroll = scroller.scrollTop
    const { up, past } = ordered()
    const compact = app.classList.contains('compact')
    const hero = up[0]
    if (hero) ctx.glance?.set({ template: 'countdown', title: `${hero.ev.emoji} ${hero.ev.title}`, target: hero.i.ts, label: dateLabel(hero.i.k, hero.ev.time, today), accent: 'purple' }).catch(() => {})
    else ctx.glance?.clear().catch(() => {})
    const rest = up.slice(1)
    const hasSample = [...events.values()].some((e) => e.sample)
    const next = hero ? (hero.i.days === 0 ? `${hero.ev.title} today` : `next ${relWord(hero.i.days)}`) : 'Nothing on the horizon'
    let h = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(parseKey(today)))}</div><h1>Countdowns</h1><div class="sub">${up.length ? `${plural(up.length, 'event', 'events')} ahead · ${esc(next)}` : esc(next)}</div></div>
<button class="new" data-act="new" aria-label="New countdown">${ic(I.plus)}</button></div>`
    if (!events.size) {
      h += emptyHTML()
    } else {
      if (hero) h += heroHTML(hero)
      if (hasSample) h += `<div class="banner">${ic(I.spark)}<div class="bt">These are examples<small>Tap one to edit it, or clear them and add your own.</small></div><button class="pill" data-act="clear-ex">Clear</button></div>`
      if (!compact) h += roadHTML(up)
      if (rest.length) {
        h += `<div class="sec static"><span>Coming up</span><span class="n">${rest.length}</span></div>`
        h += compact
          ? `<div class="mini">${rest.slice(0, 5).map(({ ev, i }) => `<button class="mi" data-edit="${esc(ev.id)}" style="--pc:${cc(ev.color)}" aria-label="${esc(ev.title)}, ${esc(relWord(i.days))}"><span>${esc(ev.emoji)}</span><b>${i.days === 0 ? 'Today' : nf.format(i.days)}</b>${i.days === 0 ? '' : 'd'}</button>`).join('')}</div>`
          : `<div class="grid">${rest.map(tileHTML).join('')}</div>`
      } else if (hero && !compact) {
        h += `<div class="empty" style="padding:18px"><p style="margin:0 0 12px">One countdown so far. What else are you waiting for?</p><div class="presets" style="margin-top:0"><button class="preset" data-preset="xmas">🎄 Christmas</button><button class="preset" data-preset="ny">🎆 New Year</button><button class="preset" data-act="new">${ic(I.plus)} Something else</button></div></div>`
      }
      if (!up.length) h += `<div class="empty"><h2>All caught up</h2><p>Everything you were counting down to has happened.</p><button class="cta" data-act="new">${ic(I.plus)}New countdown</button></div>`
      if (past.length && !compact) {
        h += `<button class="sec${pastOpen ? '' : ' closed'}" data-act="past"><span>Looking back</span><span class="n">${past.length}</span><span class="grow"></span>${ic(I.chev)}</button>`
        if (pastOpen) h += `<div class="plist">${past.map(pastHTML).join('')}</div>`
      }
      if (!compact && !hasSample && up.length) h += `<p class="hint">Tap the big number to count in weeks, hours or weekends.</p>`
    }
    scroller.innerHTML = h
    if (!anim) { scroller.querySelectorAll('.hero,.road,.tile,.past,.banner,.empty').forEach((n) => { n.style.animation = 'none' }) ; scroller.scrollTop = keepScroll }
    if (anim && hero && hero.i.days > 0) tweenNum(scroller.querySelector('[data-hn]'), heroNumber(hero.i, hero.ev).n)
    tick()
    // "It's today" — once per event per day
    const todays = up.filter((x) => x.i.days === 0 && party[x.ev.id] !== today)
    if (todays.length) {
      for (const x of todays) party[x.ev.id] = today
      for (const id of Object.keys(party)) if (!events.has(id)) delete party[id]
      save({ party })
      later(() => confetti(app.clientWidth / 2, app.clientHeight * 0.28, true, todays.map((x) => cc(x.ev.color)).concat(['#ffffff', cc('magenta')])), 350)
    }
  }

  // ───────────────────────── live ticker ─────────────────────────
  let tickT = 0
  function tick() {
    const nowKey = keyOf(todayD())
    if (nowKey !== today) { today = nowKey; renderAll(false); return }
    const el = scroller.querySelector('[data-tick]')
    if (!el) return
    const { up } = ordered()
    const hero = up[0]
    if (!hero) return
    let ms = hero.i.ts - Date.now()
    if (ms <= 0) { renderAll(false); return }
    const s = Math.floor(ms / 1000)
    const parts = [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60]
    const bs = el.querySelectorAll('b')
    parts.forEach((v, n) => { const t = n === 0 ? nf.format(v) : pad(v); if (bs[n] && bs[n].textContent !== t) bs[n].textContent = t })
    if (unitsFor(hero.i).includes(fmtPref) && fmtPref === 2) { const hn = scroller.querySelector('[data-hn]'); if (hn && !fx.size) hn.textContent = nf.format(Math.floor(ms / 36e5)) }
  }
  function startTick() { clearInterval(tickT); if (!ctx.paused) tickT = setInterval(tick, 1000) }
  cleanups.push(() => clearInterval(tickT))
  cleanups.push(ctx.onPause?.(() => { clearInterval(tickT); stopFx() }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { if (!loaded) return; today = keyOf(todayD()); renderAll(false); startTick() }) || (() => {}))
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); renderAll(false); if (layer.classList.contains('show')) paintSheet() }) || (() => {}))

  // ───────────────────────── actions ─────────────────────────
  function presetEvent(p) {
    const y = parseKey(today).getFullYear()
    const yr = (md) => (`${y}-${md}` >= today ? `${y}-${md}` : `${y + 1}-${md}`)
    if (p === 'xmas') return { title: 'Christmas', emoji: '🎄', color: 'coral', date: yr('12-25'), yearly: true }
    if (p === 'ny') return { title: 'New Year', emoji: '🎆', color: 'grape', date: yr('01-01'), yearly: true }
    if (p === 'trip') return { title: 'Vacation', emoji: '🏖️', color: 'sky', date: keyOf(addDays(parseKey(today), 30)), yearly: false, _open: true }
    if (p === 'bday') return { title: 'My birthday', emoji: '🎂', color: 'magenta', date: keyOf(addDays(parseKey(today), 60)), yearly: true, _open: true }
    return null
  }
  function addEvent(base, burst = true) {
    const ev = sanitize({ id: uid(), time: null, created: Date.now(), start: today, ...base })
    if (!ev) return
    events.set(ev.id, ev)
    put(ev)
    renderAll(false)
    if (burst) {
      const t = scroller.querySelector(`[data-edit="${CSS.escape(ev.id)}"]`)
      const a = app.getBoundingClientRect()
      if (t) { t.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' }); const r = t.getBoundingClientRect(); confetti(r.left - a.left + r.width / 2, r.top - a.top + Math.min(r.height / 2, 80), false, [cc(ev.color), '#ffffff', cc('magenta')]) }
    }
    return ev
  }
  function clearExamples() {
    const gone = [...events.values()].filter((e) => e.sample)
    for (const e of gone) { events.delete(e.id); del(e.id) }
    renderAll(true)
    toast(`Cleared ${plural(gone.length, 'example', 'examples')}`, () => { for (const e of gone) { events.set(e.id, e); put(e) } renderAll(false) })
  }
  function addExamples() { for (const ev of samples()) { events.set(ev.id, ev); put(ev) } renderAll(true) }

  scroller.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act],[data-edit],[data-preset]')
    if (!b) return
    const act = b.dataset.act
    if (act === 'unit') {
      e.stopPropagation()
      const { up } = ordered(); const h = up[0]
      if (!h) return
      const us = unitsFor(h.i), cur = us.includes(fmtPref) ? fmtPref : 0
      fmtPref = us[(us.indexOf(cur) + 1) % us.length]; save({ fmt: fmtPref })
      const hn = heroNumber(h.i, h.ev)
      b.innerHTML = `<b data-hn>${nf.format(hn.n)}</b><span>${esc(hn.unit)}<small>${ic(I.swap)}${esc(hn.extra)}</small></span>`
      b.classList.remove('flip'); void b.offsetWidth; b.classList.add('flip')
      return
    }
    if (act === 'retry') { scroller.innerHTML = '<div class="sk" style="height:250px;margin-top:60px;border-radius:26px"></div>'; load(); return }
    if (act === 'new') { openSheet(null); return }
    if (act === 'clear-ex') { clearExamples(); return }
    if (act === 'examples') { addExamples(); return }
    if (act === 'past') { pastOpen = !pastOpen; save({ pastOpen }); renderAll(false); return }
    if (b.dataset.preset) {
      const p = presetEvent(b.dataset.preset)
      if (!p) return
      if (p._open) { const { _open, ...rest } = p; openSheet(null, rest); return }
      const ev = addEvent(p)
      if (ev) toast(`${ev.emoji} ${ev.title} added`, () => { events.delete(ev.id); del(ev.id); renderAll(false) })
      return
    }
    if (b.dataset.edit) openSheet(b.dataset.edit)
  })

  // ───────────────────────── sheet (new / edit) ─────────────────────────
  let draft = null, editId = null, closeT = 0
  function openSheet(id, preset) {
    const ev = id ? events.get(id) : null
    if (id && !ev) return
    editId = id
    draft = ev ? { ...ev } : { title: '', emoji: '🎉', color: 'magenta', date: keyOf(addDays(parseKey(today), 7)), time: null, yearly: false, ...(preset || {}) }
    paintSheet(true)
    clearTimeout(closeT)
    layer.classList.add('show')
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
    if (!ev && !preset) later(() => { try { sbody.querySelector('[data-f=title]')?.focus({ preventScroll: true }) } catch {} }, 360)
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    try { document.activeElement?.blur?.() } catch {}
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; draft = null; editId = null }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  function previewText() {
    if (!draft || !validKey(draft.date)) return { d: '—', s: 'Pick a date' }
    const i = info({ ...draft, created: Date.now(), start: draft.start || today }, today)
    const when = dateLabel(i.k, draft.time, today)
    return { d: i.days === 0 ? 'Today' : i.days > 0 ? `${nf.format(i.days)}d` : `${nf.format(-i.days)}d ago`, s: Math.abs(i.days) <= 1 ? `${relWord(i.days)} · ${when}` : when }
  }
  function paintPreview() {
    const pv = sbody.querySelector('.prev'); if (!pv || !draft) return
    const [c1, c2] = grad(draft.color)
    pv.style.setProperty('--c1', c1); pv.style.setProperty('--c2', c2)
    sbody.style.setProperty('--pcur', cc(draft.color))
    const p = previewText()
    pv.querySelector('.pmj').textContent = draft.emoji
    pv.querySelector('.pv b').textContent = draft.title.trim() || 'Your event'
    pv.querySelector('.pv small').textContent = p.s
    pv.querySelector('.pd').textContent = p.d
    const sv = sbody.querySelector('.save'); if (sv) sv.disabled = !draft.title.trim() || !validKey(draft.date)
  }
  function paintSheet(fresh) {
    if (!draft) return
    const T = parseKey(today), y = T.getFullYear()
    const qd = [['+1 week', keyOf(addDays(T, 7))], ['+1 month', keyOf(new Date(y, T.getMonth() + 1, T.getDate()))], ['+100 days', keyOf(addDays(T, 100))], ['New Year', `${y + 1}-01-01`], ['+1 year', keyOf(new Date(y + 1, T.getMonth(), T.getDate()))]]
    sbody.innerHTML = `
<div class="shd"><b>${editId ? 'Edit countdown' : 'New countdown'}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="prev"><span class="pmj"></span><span class="pv"><b></b><small></small></span><span class="pd"></span></div>
<label class="lbl" for="cd-title">What are you waiting for?</label>
<input id="cd-title" class="fld" data-f="title" type="text" inputmode="text" enterkeyhint="done" maxlength="80" autocomplete="off" autocapitalize="sentences" placeholder="Trip to Japan, Sam’s wedding…" value="${esc(draft.title)}">
<label class="lbl" for="cd-date">When</label>
<div class="row2"><input id="cd-date" class="fld" data-f="date" type="date" value="${esc(draft.date)}" aria-label="Date">${draft.time ? `<input class="fld" data-f="time" type="time" value="${esc(draft.time)}" aria-label="Time" style="flex:0 0 130px">` : ''}</div>
<div class="qds">${qd.map(([l, k]) => `<button class="qd" data-qd="${k}">${l}</button>`).join('')}</div>
<div class="tgl" style="margin-top:8px"><div class="tg">At a set time<small>${draft.time ? 'Counts down to the minute' : 'All day — counts to the start of the day'}</small></div><button class="sw${draft.time ? ' on' : ''}" data-s="time" role="switch" aria-checked="${!!draft.time}" aria-label="At a set time"></button></div>
<div class="tgl"><div class="tg">Repeats every year<small>Birthdays, anniversaries, holidays</small></div><button class="sw${draft.yearly ? ' on' : ''}" data-s="yearly" role="switch" aria-checked="${draft.yearly}" aria-label="Repeats every year"></button></div>
<span class="lbl">Colour</span>
<div class="sws">${COLS.map((c) => `<button data-col="${c.k}" class="${c.k === draft.color ? 'on' : ''}" style="--pc:${cc(c.k)}" aria-label="${c.n}"></button>`).join('')}</div>
<span class="lbl">Emoji</span>
<div class="ems">${EMOJI.map((m) => `<button class="em${m === draft.emoji ? ' on' : ''}" data-em="${m}" aria-label="${m}">${m}</button>`).join('')}</div>
<div class="serr"></div>
<div class="sact">${editId ? `<button class="del" data-s="delete">${ic(I.trash)}Delete</button>` : ''}<button class="save" data-s="save">${editId ? 'Save' : 'Start countdown'}</button></div>`
    if (fresh) sbody.scrollTop = 0
    paintPreview()
  }
  sbody.addEventListener('input', (e) => {
    const f = e.target.dataset?.f; if (!f || !draft) return
    if (f === 'title') draft.title = e.target.value
    if (f === 'date') draft.date = e.target.value
    if (f === 'time') draft.time = /^\d{2}:\d{2}/.test(e.target.value) ? e.target.value.slice(0, 5) : draft.time
    paintPreview()
  })
  sbody.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset?.f === 'title') { e.preventDefault(); e.target.blur() } })
  sbody.addEventListener('click', (e) => {
    if (!draft) return
    const b = e.target.closest('button'); if (!b) return
    if (b.dataset.qd) { draft.date = b.dataset.qd; const d = sbody.querySelector('[data-f=date]'); if (d) d.value = draft.date; paintPreview(); return }
    if (b.dataset.col) { draft.color = b.dataset.col; sbody.querySelectorAll('.sws button').forEach((x) => x.classList.toggle('on', x === b)); paintPreview(); return }
    if (b.dataset.em) { draft.emoji = b.dataset.em; sbody.querySelectorAll('.em').forEach((x) => x.classList.toggle('on', x === b)); paintPreview(); return }
    const s = b.dataset.s
    if (s === 'close') { closeSheet(); return }
    if (s === 'time') { draft.time = draft.time ? null : '09:00'; const top = sbody.scrollTop; paintSheet(); sbody.scrollTop = top; return }
    if (s === 'yearly') { draft.yearly = !draft.yearly; b.classList.toggle('on', draft.yearly); b.setAttribute('aria-checked', String(draft.yearly)); paintPreview(); return }
    if (s === 'delete' && editId) {
      const ev = events.get(editId); if (!ev) { closeSheet(); return }
      events.delete(ev.id); del(ev.id); closeSheet(); renderAll(false)
      toast(`Deleted “${ev.title.length > 22 ? ev.title.slice(0, 21) + '…' : ev.title}”`, () => { events.set(ev.id, ev); put(ev); renderAll(false) })
      return
    }
    if (s === 'save') {
      const title = draft.title.trim()
      if (!title) { sbody.querySelector('.serr').textContent = 'Give it a name first.'; return }
      if (!validKey(draft.date)) { sbody.querySelector('.serr').textContent = 'Pick a date.'; return }
      if (editId) {
        const old = events.get(editId)
        if (old) {
          const changedDate = old.date !== draft.date
          const ev = sanitize({ ...old, ...draft, title, sample: changedDate || old.title !== title ? false : old.sample, start: changedDate && !old.yearly ? (old.start && old.start < today ? old.start : today) : old.start })
          if (ev) { events.set(ev.id, ev); put(ev) }
        }
        closeSheet(); renderAll(false)
      } else {
        const { id, ...rest } = draft
        closeSheet()
        later(() => addEvent({ ...rest, title }), 120)
      }
    }
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to top
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const start = (e) => {
      if (e.target.closest('input,.qds')) return
      if (!e.target.closest('.grab') && sbody.scrollTop > 0) return
      y0 = e.touches[0].clientY; dy = 0; dragging = true; t0 = Date.now()
    }
    const move = (e) => {
      if (!dragging) return
      dy = e.touches[0].clientY - y0
      if (dy <= 0) { panel.style.transform = ''; panel.classList.remove('drag'); return }
      panel.classList.add('drag')
      panel.style.transform = `translateY(${dy}px)`
      if (e.cancelable) e.preventDefault()
    }
    const end = () => {
      if (!dragging) return
      dragging = false
      panel.classList.remove('drag')
      const v = dy / Math.max(1, Date.now() - t0)
      if (dy > 120 || (dy > 40 && v > 0.6)) closeSheet()
      else panel.style.transform = ''
    }
    panel.addEventListener('touchstart', start, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', end)
    grab.addEventListener('click', closeSheet)
  }

  // ───────────────────────── go ─────────────────────────
  await load()
}
