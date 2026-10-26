// nexow:mobile-ready
// Sleep Log — a night-time diary. Log a night on a 24-hour dial (drag the moon to bedtime, the
// sun to wake-up, or the arc to shift both), rate it, and read the last 7 nights as duration
// bars against a goal line or as a bedtime-to-wake schedule, with 7-day averages underneath.
//
// STORAGE (ctx.store — one key per night, so two devices never clobber each other)
//   n:<YYYY-MM-DD> -> { d: the MORNING you woke up (local date), bed: minutes after midnight
//                      (0..1439), wake: minutes after midnight, q: 0..5 (0 = not rated),
//                      at: ms of the last edit, sample?: true on the first-run examples }
//   settings       -> { goal: minutes of sleep per night (default 480) }
//   meta           -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI prefs only: view ('dur' | 'sched'), all (history expanded).
// Dates are LOCAL calendar days built with getFullYear/getMonth/getDate (DST safe).
// Nothing touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('slw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })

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
  let PAL = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: dusk violet for the night, sunrise amber for the wake-up.
    const ac = dark ? '#a99cff' : '#5b47d6'
    const ac2 = dark ? '#d9a6ff' : '#9a5fe0'
    const wk = dark ? '#ffbe5c' : '#e0890b'
    const bg = dark ? mix(bg0, '#141235', 0.4) : mix(bg0, '#ebe7fb', 0.62)
    const sf = dark ? mix(bg, '#ffffff', 0.055) : '#ffffff'
    PAL = { ac, ac2, wk, tx, bg, sf }
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.07),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.48),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#1e1650', 0.1),
      '--ac': ac,
      '--ac2': ac2,
      '--wk': wk,
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.11),
      '--ac-ink': dark ? '#15113a' : '#ffffff',
      '--short': dark ? '#ff8aa6' : '#d43d64',
      '--good': dark ? '#5ee0a8' : '#0f9467',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(30,22,80,.05), 0 8px 26px rgba(30,22,80,.075)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(18,12,48,.32)',
      '--night': dark ? 'linear-gradient(158deg,#17133d 0%,#2a2170 58%,#4a2f7f 100%)' : 'linear-gradient(158deg,#211a5a 0%,#3d2d97 56%,#7b4bab 100%)'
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
  const todayKey = () => keyOf(new Date())
  const shiftKey = (k, n) => keyOf(addDays(parseKey(k), n))
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtMonD = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtClock = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtHour = new Intl.DateTimeFormat(LOC, { hour: 'numeric' })
  const norm = (m) => ((Math.round(m) % 1440) + 1440) % 1440
  const clock = (m) => fmtClock.format(new Date(2000, 0, 1, Math.floor(norm(m) / 60), norm(m) % 60))
  const hourLbl = (m) => fmtHour.format(new Date(2000, 0, 1, Math.floor(norm(m) / 60), 0))
  const durOf = (n) => norm(n.wake - n.bed)
  const hm = (min) => { const m = Math.max(0, Math.round(min)); const h = Math.floor(m / 60), r = m % 60; return h ? `${h}h ${pad(r)}m` : `${r}m` }
  const hmShort = (min) => { const m = Math.max(0, Math.round(min)); return `${Math.floor(m / 60)}:${pad(m % 60)}` }
  const signHm = (min) => (min >= 0 ? '+' : '−') + hm(Math.abs(min))
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const QL = ['Not rated', 'Awful', 'Poor', 'OK', 'Good', 'Great']
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".6" fill="currentColor"/>',
    wave: '<path d="M3 12c2-4 4-4 6 0s4 4 6 0 4-4 6 0"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8 6.8 19.5l1-5.8L3.6 9.6l5.8-.8z"/>',
    chev: '<path d="M8 10l4 4 4-4"/>'
  }
  // Circular statistics on clock minutes: a mean bedtime of 11:30 PM and 12:30 AM is midnight.
  function circ(list) {
    if (!list.length) return { mean: null, sd: null }
    let s = 0, c = 0
    for (const m of list) { const a = (m / 1440) * Math.PI * 2; s += Math.sin(a); c += Math.cos(a) }
    s /= list.length; c /= list.length
    const R = Math.min(1, Math.hypot(s, c))
    const mean = norm((Math.atan2(s, c) / (Math.PI * 2)) * 1440)
    const sd = R > 0 ? Math.sqrt(-2 * Math.log(R)) * (1440 / (Math.PI * 2)) : 720
    return { mean, sd }
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'sl-app'
  app.innerHTML = `
<style>
#root.slw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.slw>#sl-app{overflow:hidden!important;min-height:0}
#sl-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#sl-app *{box-sizing:border-box}
#root #sl-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s}
#root #sl-app svg{max-height:none!important;max-width:none!important}
#root #sl-app h1,#root #sl-app h2,#root #sl-app p,#root #sl-app label{overflow-wrap:normal}
#root #sl-app :is(.new,.hero,.pill,.cta,.seg button,.chip,.q,.nb,.save,.del,.iconbtn,.row,.more,.ghost,.step):active{transform:scale(.96)}
#sl-app .ic{width:20px;height:20px;flex:none}
#sl-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#sl-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#sl-app .hd .t{flex:1;min-width:0}
#sl-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden}
#sl-app .eyebrow .ic{width:15px;height:15px}
#sl-app h1{margin:2px 0 0;font-size:32px;line-height:1.08;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sl-app .sub{margin-top:5px;color:var(--mu);font-size:14px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sl-app .sub b{color:var(--ac);font-weight:750}
#root #sl-app .new{width:48px;height:48px;border-radius:24px;flex:none;display:grid;place-items:center;background:var(--ac);color:var(--ac-ink);box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 40%,transparent);margin-bottom:2px}
#sl-app .new .ic{width:24px;height:24px}
/* banner + nudge */
#sl-app .banner{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);color:var(--tx);font-size:13.5px;font-weight:600;animation:sl-in .45s both}
#sl-app .banner span{flex:1;min-width:0;line-height:1.3}
#root #sl-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none;box-shadow:var(--shadow)}
#sl-app .nudge{display:flex;align-items:center;gap:12px;margin-top:14px;padding:12px 12px 12px 14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:sl-in .45s both}
#sl-app .nudge .ico{width:38px;height:38px;border-radius:13px;display:grid;place-items:center;background:color-mix(in srgb,var(--wk) 16%,transparent);color:var(--wk);flex:none}
#sl-app .nudge .tx{flex:1;min-width:0}
#sl-app .nudge b{display:block;font-size:15px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sl-app .nudge small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #sl-app .pill{height:40px;padding:0 16px;border-radius:20px;background:var(--ac);color:var(--ac-ink);font-weight:750;font-size:14px;flex:none}
/* hero */
#root #sl-app .hero{position:relative;display:block;width:100%;margin-top:14px;padding:16px 16px 14px 18px;border-radius:26px;color:#fff;text-align:left;overflow:hidden;background:var(--night);border:var(--border);
  box-shadow:0 16px 36px rgba(40,26,120,.32);animation:sl-in .5s both}
#sl-app .stars{position:absolute;inset:0;pointer-events:none}
#sl-app .stars i{position:absolute;width:2px;height:2px;border-radius:50%;background:#fff;opacity:.55;animation:sl-tw 3.2s ease-in-out infinite}
#sl-app .hero .glow{position:absolute;right:-70px;bottom:-90px;width:240px;height:240px;border-radius:50%;background:radial-gradient(circle,rgba(255,190,110,.35),rgba(255,190,110,0) 66%);pointer-events:none}
#sl-app .hero .top{position:relative;display:flex;align-items:center;gap:8px}
#sl-app .hero .lab{flex:1;min-width:0;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;opacity:.82;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sl-app .hero .exh{flex:none;height:22px;line-height:22px;padding:0 8px;border-radius:7px;background:rgba(255,255,255,.18);font-size:10.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;display:none}
/* the card view hides the examples banner, so the hero carries the mark there */
#sl-app.compact .hero .exh{display:block}
#sl-app.compact .hero.sx .qp .w{display:none}
#sl-app .qp{display:flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:13px;background:rgba(255,255,255,.14);font-size:12.5px;font-weight:700;white-space:nowrap;flex:none}
#sl-app .dots{display:inline-flex;gap:3px}
#sl-app .dots i{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.28}
#sl-app .dots i.on{opacity:1}
#sl-app .hero .mid{position:relative;display:flex;align-items:center;gap:10px;margin-top:6px}
#sl-app .hero .big{flex:1;min-width:0}
#sl-app .hero .dur{display:flex;align-items:baseline;gap:3px;font-weight:850;letter-spacing:-.04em;line-height:1;white-space:nowrap}
#sl-app .hero .dur b{font-size:clamp(48px,15.4vw,60px)}
#sl-app .hero .dur em{font-style:normal;font-size:24px;font-weight:750;opacity:.75;margin-right:6px;letter-spacing:-.01em}
#sl-app .hero .times{display:flex;flex-direction:column;gap:4px;margin-top:10px;font-size:14px;font-weight:650}
#sl-app .hero .times span{display:flex;align-items:center;gap:7px;white-space:nowrap}
#sl-app .hero .times .ic{width:16px;height:16px}
#sl-app .hero .times .mo{color:#c9c0ff}
#sl-app .hero .times .su{color:#ffcd80}
#sl-app .hero .ring{flex:none;width:clamp(104px,32vw,128px);height:auto;aspect-ratio:1}
#sl-app .hero .foot{position:relative;margin-top:12px}
#sl-app .hero .gl{display:flex;justify-content:space-between;gap:8px;font-size:12.5px;font-weight:700;opacity:.9;white-space:nowrap}
#sl-app .hero .gl b{font-weight:800}
#sl-app .hero .gb{position:relative;height:8px;margin-top:6px;border-radius:4px;background:rgba(255,255,255,.15);overflow:hidden}
#sl-app .hero .gb i{position:absolute;left:0;top:0;bottom:0;border-radius:4px;background:linear-gradient(90deg,#b7a8ff,#ffc56b);transform-origin:left;animation:sl-bar .9s cubic-bezier(.2,.8,.2,1) both}
/* empty */
#sl-app .empty{position:relative;margin-top:14px;padding:22px 20px 20px;border-radius:26px;color:#fff;background:var(--night);border:var(--border);overflow:hidden;text-align:center;animation:sl-in .5s both}
#sl-app .empty .art{position:relative;width:92px;height:92px;margin:4px auto 10px;border-radius:50%;box-shadow:inset 26px -12px 0 0 #ffd27a;filter:drop-shadow(0 0 22px rgba(255,205,120,.55));transform:rotate(-12deg);animation:sl-bob 5s ease-in-out infinite}
#sl-app .empty h2{position:relative;margin:0;font-size:22px;font-weight:800;letter-spacing:-.015em}
#sl-app .empty p{position:relative;margin:6px auto 0;max-width:290px;font-size:14px;line-height:1.4;opacity:.82}
#sl-app .empty .acts{position:relative;display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap}
#root #sl-app .cta{height:46px;padding:0 20px;border-radius:23px;background:#fff;color:#2a1f78;font-weight:800;font-size:15px}
#root #sl-app .cta.alt{background:rgba(255,255,255,.16);color:#fff}
/* cards */
#sl-app .card{margin-top:14px;padding:14px 14px 12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:sl-in .5s both}
#sl-app .ch{display:flex;align-items:center;gap:10px}
#sl-app .ch h3{flex:1;min-width:0;margin:0;font-size:17px;font-weight:800;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sl-app .seg{display:flex;padding:3px;border-radius:14px;background:var(--sf2);flex:none}
#root #sl-app .seg button{height:30px;padding:0 11px;border-radius:11px;font-size:13px;font-weight:700;color:var(--mu)}
#root #sl-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(20,10,60,.12)}
#sl-app .chartbox{position:relative;margin-top:8px;height:196px}
#sl-app .chartbox svg{display:block;width:100%;height:196px;overflow:visible}
#sl-app .chartbox .hit{cursor:pointer}
#sl-app .bar{transform-box:fill-box;transform-origin:50% 100%}
#sl-app .anim .bar{animation:sl-grow .65s cubic-bezier(.2,.8,.2,1) both}
#sl-app .anim .bar.drop{animation-name:sl-drop}
#sl-app .legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:4px;font-size:12px;color:var(--mu);font-weight:600}
#sl-app .legend span{display:flex;align-items:center;gap:6px;white-space:nowrap}
#sl-app .legend i{width:14px;height:0;border-top:2px dashed var(--ac)}
#sl-app .legend i.sw{width:10px;height:10px;border:0;border-radius:3px;background:linear-gradient(180deg,var(--ac2),var(--ac))}
#sl-app .legend i.ms{width:10px;height:10px;border:1.5px dashed var(--mu);border-radius:3px}
#sl-app .legend i.sc{width:10px;height:10px;border:0;border-radius:3px;background:linear-gradient(180deg,var(--ac),var(--wk))}
#sl-app .stats{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}
#sl-app .st{padding:13px 14px 12px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0;animation:sl-in .5s both}
#sl-app .st .k{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden}
#sl-app .st .k .ic{width:15px;height:15px}
#sl-app .st .v{margin-top:6px;font-size:25px;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sl-app .st .s{margin-top:2px;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sl-app .st .s.g{color:var(--good)}
#sl-app .st .s.b{color:var(--short)}
#sl-app .ins{display:flex;align-items:center;gap:12px;padding:6px 0}
#sl-app .ins+.ins{border-top:1px solid var(--hair)}
#sl-app .ins .ico{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;flex:none;background:var(--ac-soft);color:var(--ac)}
#sl-app .ins .ico .ic{width:19px;height:19px}
#sl-app .ins .tx{flex:1;min-width:0}
#sl-app .ins b{display:block;font-size:14.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sl-app .ins small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sl-app .goal{display:flex;align-items:center;gap:6px;flex:none}
@media (max-width:380px){#sl-app .ins.gr .ico{display:none}}
#sl-app .goal .gv{min-width:70px;text-align:center;font-size:17px;font-weight:800;letter-spacing:-.01em;white-space:nowrap}
#root #sl-app .step{width:40px;height:40px;border-radius:14px;background:var(--sf2);color:var(--ac);display:grid;place-items:center;flex:none}
#root #sl-app .step[disabled]{opacity:.35}
/* history */
#sl-app .sec{display:flex;align-items:baseline;gap:8px;margin:22px 4px 6px}
#sl-app .sec h3{flex:1;margin:0;font-size:19px;font-weight:800;letter-spacing:-.015em}
#sl-app .sec small{font-size:13px;color:var(--mu);font-weight:600}
#sl-app .list{border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:sl-in .5s both}
#root #sl-app .row{display:flex;align-items:center;gap:12px;width:100%;min-height:60px;padding:9px 14px;text-align:left;border-top:1px solid var(--hair)}
#root #sl-app .row:first-child{border-top:0}
#sl-app .row .dt{width:46px;flex:none;line-height:1.15}
#sl-app .row .dt b{display:block;font-size:15px;font-weight:800}
#sl-app .row .dt small{display:block;font-size:12px;color:var(--mu);font-weight:600}
#sl-app .row .tl{display:block;flex:1;min-width:0}
#sl-app .row .tr{display:block;position:relative;height:10px;border-radius:5px;background:var(--sf2)}
#sl-app .row .tr i{position:absolute;top:0;bottom:0;border-radius:5px;background:linear-gradient(90deg,var(--ac),var(--ac2) 60%,var(--wk))}
#sl-app .row .tr u{position:absolute;top:-3px;bottom:-3px;width:1px;background:var(--hair)}
#sl-app .row .tt{display:flex;justify-content:space-between;gap:6px;margin-top:5px;font-size:11.5px;color:var(--mu);font-weight:600;white-space:nowrap}
#sl-app .row .dv{flex:none;width:66px;text-align:right;line-height:1.15}
#sl-app .row .dv b{display:block;font-size:15px;font-weight:800;white-space:nowrap}
#sl-app .row .dv .dots{margin-top:4px;color:var(--ac)}
#sl-app .row .ex{display:inline-block;margin-left:4px;padding:0 5px;border-radius:5px;background:var(--ac-soft);color:var(--ac);font-size:10px;font-weight:800;letter-spacing:.04em;vertical-align:1px}
#root #sl-app .more{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:48px;border-top:1px solid var(--hair);color:var(--ac);font-weight:750;font-size:14px}
#sl-app .more .ic{width:18px;height:18px;transition:transform .2s}
#sl-app .more.up .ic{transform:rotate(180deg)}
#sl-app .note{margin:14px 6px 0;font-size:12px;color:var(--mu);text-align:center;line-height:1.4}
/* skeleton + error */
#sl-app .sk{background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:sl-sh 1.3s linear infinite}
#sl-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#sl-app .err b{display:block;font-size:18px;font-weight:800}
#sl-app .err p{margin:6px 0 16px;color:var(--mu);font-size:14px}
#root #sl-app .err button{height:46px;padding:0 24px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:800}
/* sheet */
#sl-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important}
#sl-app .layer.show{display:block}
#sl-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#sl-app .layer.open .scrim{opacity:1}
#sl-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:94%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--sf);box-shadow:0 -10px 40px rgba(10,6,40,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);max-width:none!important}
#sl-app .layer.open .panel{transform:translateY(0)}
#sl-app .panel.drag{transition:none}
#sl-app .grab{display:grid;place-items:center;height:22px;flex:none;cursor:grab;touch-action:none}
#sl-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#sl-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 18px max(16px,env(safe-area-inset-bottom))}
#sl-app .shd{display:flex;align-items:center;gap:10px;padding:2px 0 6px}
#sl-app .shd b{flex:1;font-size:20px;font-weight:800;letter-spacing:-.015em}
#root #sl-app .iconbtn{width:40px;height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none}
#sl-app .lbl{display:block;margin:10px 2px 7px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#root #sl-app .chips{max-width:none!important;display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:0 -18px;padding:0 18px 2px;touch-action:pan-x}
#sl-app .chips::-webkit-scrollbar{display:none}
#root #sl-app .chip{position:relative;flex:none;width:52px;height:58px;border-radius:17px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1}
#sl-app .chip small{font-size:11.5px;font-weight:700;color:var(--mu)}
#sl-app .chip b{font-size:18px;font-weight:800}
#sl-app .chip.has::after{content:"";position:absolute;bottom:6px;width:5px;height:5px;border-radius:50%;background:var(--ac)}
#root #sl-app .chip.on{background:var(--ac);color:var(--ac-ink)}
#sl-app .chip.on small{color:inherit;opacity:.85}
#sl-app .chip.on.has::after{background:var(--ac-ink)}
#sl-app .dialw{position:relative;display:flex;justify-content:center;margin-top:10px}
#sl-app .dial{width:min(272px,100%);height:auto;aspect-ratio:1;touch-action:none;display:block;overflow:visible}
#sl-app .dial .hdl{transition:transform .12s}
#sl-app .dial .hdl.act circle{stroke-width:4}
#sl-app .reads{display:grid;gap:8px;margin-top:8px}
#sl-app .rd{display:flex;align-items:center;gap:10px;padding:7px 8px 7px 14px;border-radius:18px;background:var(--sf2);min-width:0}
#sl-app .rd .k{flex:none;width:92px;display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#sl-app .rd .k .ic{width:15px;height:15px}
#sl-app .rd.b .k .ic{color:var(--ac)}
#sl-app .rd.w .k .ic{color:var(--wk)}
#sl-app .rd .vv{flex:1;min-width:0;display:flex;align-items:center;gap:6px}
#sl-app .rd .vv b{flex:1;min-width:0;font-size:20px;font-weight:800;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #sl-app .nb{width:42px;height:40px;border-radius:13px;background:var(--sf);color:var(--tx);display:grid;place-items:center;flex:none}
#sl-app .nb .ic{width:16px;height:16px}
#sl-app .qs{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}
#root #sl-app .q{height:56px;border-radius:16px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;font-size:12.5px;font-weight:700;color:var(--mu)}
#root #sl-app .q.on{background:var(--ac);color:var(--ac-ink)}
#sl-app .q .dots i{width:5px;height:5px}
#sl-app .serr{min-height:18px;margin-top:8px;font-size:13px;color:var(--short);text-align:center;font-weight:650}
#sl-app .sact{position:sticky;bottom:0;z-index:2;display:flex;gap:10px;margin-top:2px;padding:8px 0 4px;background:var(--sf)}
#root #sl-app .del{height:52px;padding:0 18px;border-radius:26px;color:var(--short);background:color-mix(in srgb,var(--short) 11%,transparent);font-weight:750;font-size:15px;display:flex;align-items:center;gap:6px}
#root #sl-app .save{flex:1;height:52px;border-radius:26px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16.5px;transition:opacity .2s,transform .14s}
#root #sl-app .save[disabled]{opacity:.45}
/* toast + fx */
#root #sl-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:50px;border-radius:22px;background:#1b1640;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.1);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #sl-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#sl-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:6px}
#root #sl-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#c9bfff;font-weight:750}
#sl-app .toast.noact button{display:none}
#root #sl-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#sl-app.compact .scroll{padding:10px 12px 12px;overflow:hidden}
#root #sl-app.compact :is(.banner,.nudge,.card,.stats,.sec,.list,.note,.sub){display:none}
#sl-app.compact h1{font-size:21px}
#sl-app.compact .eyebrow{font-size:11px}
#root #sl-app.compact .new{width:40px;height:40px}
#sl-app.compact .hd{padding:0}
#root #sl-app.compact .hero{margin-top:10px;padding:12px 14px 12px 16px;border-radius:22px}
#sl-app.compact .hero .dur b{font-size:46px}
#sl-app.compact .hero .dur em{font-size:19px}
#sl-app.compact .hero .ring{width:104px;height:104px}
#sl-app.compact .hero .times{margin-top:6px;font-size:13px;gap:2px}
#sl-app.compact .hero .foot{margin-top:8px}
#sl-app.compact .empty{margin-top:10px;padding:14px}
#sl-app.compact .empty .art{width:52px;height:52px;margin:0 auto 6px;box-shadow:inset 15px -7px 0 0 #ffd27a}
#sl-app.compact .empty p{display:none}
@keyframes sl-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes sl-grow{from{transform:scaleY(0)}to{transform:none}}
@keyframes sl-drop{from{transform:scaleY(0);transform-origin:50% 0}to{transform:none;transform-origin:50% 0}}
@keyframes sl-bar{from{transform:scaleX(0)}to{transform:none}}
@keyframes sl-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes sl-tw{0%,100%{opacity:.25}50%{opacity:.9}}
@keyframes sl-bob{0%,100%{transform:rotate(-12deg) translateY(0)}50%{transform:rotate(-12deg) translateY(-5px)}}
@media (prefers-reduced-motion:reduce){#sl-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Log a night"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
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
  let lastW = app.clientWidth
  try {
    const ro = new ResizeObserver(() => {
      const was = app.classList.contains('compact'); sizeCheck()
      if (!loaded) return
      if (was !== app.classList.contains('compact') || Math.abs(app.clientWidth - lastW) > 2) { lastW = app.clientWidth; renderAll(false) }
    })
    ro.observe(app); cleanups.push(() => ro.disconnect())
  } catch {}

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:110px;height:12px;border-radius:6px"></div><div class="sk" style="width:210px;height:32px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:170px;height:12px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:48px;height:48px;border-radius:50%"></div></div>
<div class="sk" style="height:236px;margin-top:14px;border-radius:26px"></div>
<div class="sk" style="height:270px;margin-top:14px;border-radius:22px"></div>
<div class="stats">${'<div class="sk" style="height:92px;border-radius:20px"></div>'.repeat(4)}</div>`

  // ───────────────────────── one rAF loop (tweens + star burst) ─────────────────────────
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

  function tweenDur(bEl, eEl, to) {
    const set = (v) => { const m = Math.max(0, Math.round(v)); bEl.textContent = String(Math.floor(m / 60)); eEl.textContent = 'h'; const mm = eEl.nextElementSibling; if (mm) { mm.textContent = pad(m % 60) } }
    if (reduced) { set(to); return }
    let t0 = 0
    const tk = { step(now) { if (!t0) t0 = now; const p = Math.min(1, (now - t0) / 800); set(to * (1 - Math.pow(1 - p, 3))); return p < 1 }, end() { set(to) } }
    set(0); fx.add(tk); kick()
    // headless / backgrounded frames may never fire: land on the true value regardless
    setTimeout(() => { if (fx.has(tk)) { fx.delete(tk); set(to) } }, 1200)
  }
  let fxCanvas = null
  function starBurst(x, y) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = H * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = ['#ffd27a', '#ffffff', PAL.ac, PAL.ac2, '#ffb347']
    const ps = Array.from({ length: 46 }, () => {
      const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * 6
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, r: 2.5 + Math.random() * 4, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, c: pal[(Math.random() * pal.length) | 0], life: 1 }
    })
    const star = (r) => { g.beginPath(); for (let i = 0; i < 10; i++) { const rr = i % 2 ? r * 0.45 : r, a = (i / 10) * Math.PI * 2 - Math.PI / 2; g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) } g.closePath(); g.fill() }
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(2.5, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          p.vy += 0.16 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= 0.012 * dt
          if (p.life <= 0 || p.y > H + 20) continue
          alive++
          g.save(); g.globalAlpha = Math.min(1, p.life * 1.4); g.fillStyle = p.c; g.translate(p.x, p.y); g.rotate(p.rot); star(p.r); g.restore()
        }
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, H) }
    })
    kick()
  }

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.classList.toggle('noact', !undo)
    toastEl.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 5000 : 2600)
  }
  function hideToast() { clearTimeout(toastT); toastEl.classList.remove('on'); undoFn = null }
  toastEl.querySelector('button').addEventListener('click', () => { const f = undoFn; undoFn = null; toastEl.classList.remove('on'); if (f) f() })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── data ─────────────────────────
  const nights = new Map()
  let goal = 480
  let loaded = false
  let view = ctx.state?.view === 'sched' ? 'sched' : 'dur'
  let showAll = !!ctx.state?.all
  let today = todayKey()
  let animateChart = true

  function sanitize(v) {
    if (!v || typeof v !== 'object' || !validKey(v.d)) return null
    const bed = Number(v.bed), wake = Number(v.wake)
    if (!Number.isFinite(bed) || !Number.isFinite(wake)) return null
    const q = Math.max(0, Math.min(5, Math.round(Number(v.q) || 0)))
    return { d: v.d, bed: norm(bed), wake: norm(wake), q, at: Number(v.at) || 0, ...(v.sample ? { sample: true } : {}) }
  }
  async function put(n) {
    try { await ctx.store.put('n:' + n.d, n) } catch { toast('Couldn’t save — check your connection') }
  }
  async function del(d) {
    try { await ctx.store.delete('n:' + d) } catch { toast('Couldn’t delete — try again') }
  }
  let goalT = 0
  function saveGoal() {
    clearTimeout(goalT)
    goalT = setTimeout(() => { ctx.store.put('settings', { goal }).catch(() => toast('Couldn’t save the goal')) }, 500)
  }
  cleanups.push(() => clearTimeout(goalT))

  // Example nights: a believable fortnight — weekday alarms, later weekends, one short night.
  function examples() {
    const out = []
    const T = parseKey(today)
    let seed = 7
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280 }
    for (let i = 0; i < 13; i++) {
      const wakeDay = addDays(T, -i)
      const wd = wakeDay.getDay()
      const weekend = wd === 0 || wd === 6
      let bed = (weekend ? 1440 + 20 : 1380 + 5) + Math.round((rnd() - 0.5) * 50)
      let wake = (weekend ? 8 * 60 + 40 : 6 * 60 + 50) + Math.round((rnd() - 0.5) * 30)
      if (i === 3) { bed = 1440 + 75; wake = 6 * 60 + 40 }
      if (i === 1) { bed = 1380 - 25; wake = 7 * 60 + 5 }
      const r5 = (m) => Math.round(m / 5) * 5
      const n = { d: keyOf(wakeDay), bed: norm(r5(bed)), wake: norm(r5(wake)), at: Date.now(), sample: true, q: 0 }
      const d = durOf(n)
      n.q = d >= 480 ? 5 : d >= 450 ? 4 : d >= 405 ? 3 : d >= 340 ? 2 : 1
      if (i === 5) n.q = 3
      out.push(n)
    }
    return out
  }
  async function seedExamples() {
    for (const n of examples()) { if (!nights.has(n.d)) { nights.set(n.d, n); put(n) } }
  }

  async function load() {
    loaded = false
    try {
      const rows = await ctx.store.list()
      nights.clear()
      let seeded = false
      for (const r of rows || []) {
        const k = String(r?.key || '')
        if (k === 'meta') { seeded = !!r.value?.seeded; continue }
        if (k === 'settings') { const g = Number(r.value?.goal); if (g >= 240 && g <= 720) goal = g; continue }
        if (k.startsWith('n:')) { const n = sanitize(r.value); if (n) nights.set(n.d, n) }
      }
      if (!seeded) {
        if (!nights.size) await seedExamples()
        ctx.store.put('meta', { seeded: true }).catch(() => {})
      }
      loaded = true
      renderAll(true)
    } catch (e) {
      scroller.innerHTML = `<div class="err" role="alert"><b>Couldn’t open your sleep log</b><p>${esc(e?.message || 'Storage is not reachable right now.')}</p><button data-act="retry">Retry</button></div>`
    }
  }

  // ───────────────────────── derived numbers ─────────────────────────
  const sorted = () => [...nights.values()].sort((a, b) => (a.d < b.d ? 1 : -1))
  const windowKeys = () => Array.from({ length: 7 }, (_, i) => shiftKey(today, i - 6))
  function weekStats() {
    const keys = windowKeys()
    const list = keys.map((k) => nights.get(k)).filter(Boolean)
    const durs = list.map(durOf)
    const avg = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : null
    const bed = circ(list.map((n) => n.bed)), wake = circ(list.map((n) => n.wake))
    const debt = list.reduce((a, n) => a + (goal - durOf(n)), 0)
    const best = list.reduce((b, n) => (!b || durOf(n) > durOf(b) ? n : b), null)
    const met = list.filter((n) => durOf(n) >= goal).length
    // previous 7 nights, for the trend under "Avg sleep"
    const prev = Array.from({ length: 7 }, (_, i) => nights.get(shiftKey(today, i - 13))).filter(Boolean).map(durOf)
    const pavg = prev.length >= 3 ? prev.reduce((a, b) => a + b, 0) / prev.length : null
    return { keys, list, avg, bed, wake, debt, best, met, pavg }
  }
  function streak() {
    let k = nights.has(today) ? today : shiftKey(today, -1), s = 0
    for (;;) { const n = nights.get(k); if (!n || durOf(n) < goal) break; s++; k = shiftKey(k, -1); if (s > 999) break }
    return s
  }
  const hasSamples = () => [...nights.values()].some((n) => n.sample)

  // ───────────────────────── pieces ─────────────────────────
  const dotsHtml = (q) => `<span class="dots" aria-hidden="true">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= q ? 'on' : ''}"></i>`).join('')}</span>`
  // A 24-hour ring (midnight at the top) with the sleep window drawn as an arc.
  const pt = (c, r, m) => { const a = (norm(m) / 1440) * Math.PI * 2 - Math.PI / 2; return [c + r * Math.cos(a), c + r * Math.sin(a)] }
  function arcPath(c, r, a, b) {
    const d = norm(b - a)
    if (d === 0) return ''
    const [x1, y1] = pt(c, r, a), [x2, y2] = pt(c, r, b)
    return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${r} ${r} 0 ${d > 720 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`
  }
  let gid = 0
  function ringSvg(n) {
    const c = 64, r = 50, id = 'slr' + (++gid)
    const [bx, by] = pt(c, r, n.bed), [wx, wy] = pt(c, r, n.wake)
    let ticks = ''
    for (let h = 0; h < 24; h++) {
      const big = h % 6 === 0
      const [x1, y1] = pt(c, big ? 37 : 39, h * 60), [x2, y2] = pt(c, 42, h * 60)
      ticks += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="rgba(255,255,255,${big ? 0.6 : 0.28})" stroke-width="${big ? 1.8 : 1.2}" stroke-linecap="round"/>`
    }
    const pct = Math.round((durOf(n) / goal) * 100)
    return `<svg class="ring" viewBox="0 0 128 128" aria-hidden="true">
<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${bx.toFixed(1)}" y1="${by.toFixed(1)}" x2="${wx.toFixed(1)}" y2="${wy.toFixed(1)}"><stop offset="0" stop-color="#b3a5ff"/><stop offset=".55" stop-color="#e3a2ff"/><stop offset="1" stop-color="#ffc56b"/></linearGradient></defs>
<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="rgba(255,255,255,.13)" stroke-width="12"/>
${ticks}
<path d="${arcPath(c, r, n.bed, n.wake)}" fill="none" stroke="url(#${id})" stroke-width="12" stroke-linecap="round"/>
<circle cx="${bx.toFixed(1)}" cy="${by.toFixed(1)}" r="7.5" fill="#211a5a" stroke="#c9c0ff" stroke-width="2.4"/>
<circle cx="${wx.toFixed(1)}" cy="${wy.toFixed(1)}" r="7.5" fill="#ffc56b" stroke="#fff3d6" stroke-width="2"/>
<text x="${c}" y="${c + 2}" text-anchor="middle" fill="#fff" font-size="${pct >= 100 ? 19 : 21}" font-weight="800" letter-spacing="-.5">${pct}%</text>
<text x="${c}" y="${c + 16}" text-anchor="middle" fill="rgba(255,255,255,.7)" font-size="9.5" font-weight="700" letter-spacing=".6">OF GOAL</text>
</svg>`
  }
  // hand-placed so none lands on a label or the ring
  const STARS = `<div class="stars">${[[44, 7, 0], [53, 3, 1.1], [62, 10, 2.3], [74, 4, .6], [88, 7, 1.8], [97, 15, 2.9], [55, 33, .4], [58, 55, 1.5], [52, 72, 2.6], [97, 46, 1], [97, 66, 2.1], [2, 50, 1.3], [70, 99, .8]].map(([x, y, d], i) => `<i style="left:${x}%;top:${y}%;animation-delay:${d}s;${i % 4 === 1 ? 'width:3px;height:3px;' : ''}"></i>`).join('')}</div>`

  function heroHtml(n) {
    const d = durOf(n)
    const lab = n.d === today ? 'Last night' : n.d === shiftKey(today, -1) ? 'Yesterday' : esc(fmtWd.format(parseKey(n.d)))
    const diff = d - goal
    const frac = Math.max(0.02, Math.min(1, d / goal))
    return `<button class="hero${n.sample ? ' sx' : ''}" data-act="edit" data-d="${n.d}" aria-label="Edit ${esc(fmtLong.format(parseKey(n.d)))}">${STARS}<div class="glow"></div>
<div class="top"><div class="lab">${lab} · ${esc(fmtMonD.format(parseKey(n.d)))}</div>${n.sample ? '<span class="exh">Example</span>' : ''}${n.q ? `<span class="qp">${dotsHtml(n.q)}<span class="w">${QL[n.q]}</span></span>` : ''}</div>
<div class="mid"><div class="big"><div class="dur"><b>${Math.floor(d / 60)}</b><em>h</em><b>${pad(d % 60)}</b><em>m</em></div>
<div class="times"><span class="mo">${ic(I.moon)}${esc(clock(n.bed))}</span><span class="su">${ic(I.sun)}${esc(clock(n.wake))}</span></div></div>${ringSvg(n)}</div>
<div class="foot"><div class="gl"><span>${diff === 0 ? 'Right on your goal' : diff > 0 ? `Goal met · <b>${signHm(diff)}</b>` : `<b>${hm(-diff)}</b> short of your goal`}</span><span>${hm(goal)} goal</span></div><div class="gb"><i style="width:${(frac * 100).toFixed(1)}%"></i></div></div>
</button>`
  }

  function chartSvg(W) {
    const H = 196, pl = 38, pr = 6, pt0 = 14, pb = 26, iw = W - pl - pr, ih = H - pt0 - pb
    const keys = windowKeys(), cw = iw / 7, bw = Math.min(24, cw * 0.56)
    const ents = keys.map((k) => nights.get(k) || null)
    let body = '', grid = ''
    const xl = keys.map((k, i) => {
      const cx = pl + cw * (i + 0.5), isT = k === today
      return `<text x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="11" font-weight="${isT ? 800 : 650}" fill="${isT ? 'var(--ac)' : 'var(--mu)'}">${isT ? 'Today' : esc(fmtWd.format(parseKey(k)))}</text>`
    }).join('')
    if (view === 'dur') {
      const durs = ents.filter(Boolean).map(durOf)
      const mx = Math.max(goal + 60, 540, ...durs.map((d) => d + 40))
      const top = Math.ceil(mx / 120) * 120
      const y = (v) => pt0 + ih * (1 - v / top)
      for (let v = 0; v <= top; v += 120) {
        grid += `<line x1="${pl}" x2="${W - pr}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--hair)" stroke-width="1"/>`
        if (Math.abs(v - goal) > 40) grid += `<text x="${pl - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--mu)">${v / 60}h</text>`
      }
      grid += `<line x1="${pl}" x2="${W - pr}" y1="${y(goal).toFixed(1)}" y2="${y(goal).toFixed(1)}" stroke="var(--ac)" stroke-width="1.6" stroke-dasharray="4 4"/>`
      grid += `<text x="${pl - 8}" y="${(y(goal) + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-weight="800" fill="var(--ac)">${hmShort(goal).replace(':00', 'h')}</text>`
      ents.forEach((e, i) => {
        const cx = pl + cw * (i + 0.5), x = cx - bw / 2
        if (!e) {
          body += `<g opacity=".7"><circle cx="${cx.toFixed(1)}" cy="${(y(0) - 14).toFixed(1)}" r="10" fill="none" stroke="var(--mu)" stroke-width="1.4" stroke-dasharray="3 3"/><path d="M${cx - 4} ${y(0) - 14}h8M${cx} ${y(0) - 18}v8" stroke="var(--mu)" stroke-width="1.6" stroke-linecap="round"/></g>`
          return
        }
        const d = durOf(e), met = d >= goal, h = Math.max(4, y(0) - y(d)), rx = Math.min(bw / 2, 8)
        if (!met && goal - d >= 10) body += `<rect x="${(x + 0.75).toFixed(1)}" y="${y(goal).toFixed(1)}" width="${(bw - 1.5).toFixed(1)}" height="${(y(d) - y(goal) + rx).toFixed(1)}" rx="${rx}" fill="none" stroke="var(--mu)" stroke-opacity=".55" stroke-width="1.3" stroke-dasharray="3 3"/>`
        body += `<rect class="bar" style="animation-delay:${i * 45}ms" x="${x.toFixed(1)}" y="${(y(0) - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" fill="url(#${met ? 'sl-gm' : 'sl-gs'})"/>`
        body += `<text x="${cx.toFixed(1)}" y="${(Math.min(y(d), met ? y(d) : y(goal)) - 6).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="750" fill="${met ? 'var(--tx)' : goal - d > 30 ? 'var(--short)' : 'var(--mu)'}">${hmShort(d)}</text>`
      })
    } else {
      const off = (m) => norm(m - 1080) // minutes since 6 PM
      const spans = ents.map((e) => e ? [off(e.bed), off(e.bed) + durOf(e)] : null)
      const got = spans.filter(Boolean)
      let lo = got.length ? Math.floor((Math.min(...got.map((s) => s[0])) - 30) / 60) * 60 : 240
      let hi = got.length ? Math.ceil((Math.max(...got.map((s) => s[1])) + 30) / 60) * 60 : 900
      lo = Math.max(0, lo); if (hi - lo < 540) hi = lo + 540
      const step = hi - lo > 780 ? 180 : 120
      const y = (o) => pt0 + (ih * (o - lo)) / (hi - lo)
      for (let o = Math.ceil(lo / step) * step; o <= hi; o += step) {
        grid += `<line x1="${pl}" x2="${W - pr}" y1="${y(o).toFixed(1)}" y2="${y(o).toFixed(1)}" stroke="var(--hair)" stroke-width="1"/>`
        grid += `<text x="${pl - 6}" y="${(y(o) + 4).toFixed(1)}" text-anchor="end" font-size="10" font-weight="600" fill="var(--mu)">${esc(hourLbl(1080 + o).replace(' ', ' '))}</text>`
      }
      const avgBed = circ(ents.filter(Boolean).map((e) => e.bed)).mean
      if (avgBed != null) grid += `<line x1="${pl}" x2="${W - pr}" y1="${y(off(avgBed)).toFixed(1)}" y2="${y(off(avgBed)).toFixed(1)}" stroke="var(--ac)" stroke-width="1.6" stroke-dasharray="4 4"/>`
      spans.forEach((s, i) => {
        const cx = pl + cw * (i + 0.5), x = cx - bw / 2
        if (!s) {
          body += `<g opacity=".7"><circle cx="${cx.toFixed(1)}" cy="${(pt0 + ih / 2).toFixed(1)}" r="10" fill="none" stroke="var(--mu)" stroke-width="1.4" stroke-dasharray="3 3"/><path d="M${cx - 4} ${pt0 + ih / 2}h8M${cx} ${pt0 + ih / 2 - 4}v8" stroke="var(--mu)" stroke-width="1.6" stroke-linecap="round"/></g>`
          return
        }
        const y1 = y(s[0]), h = Math.max(6, y(s[1]) - y1)
        body += `<rect class="bar drop" style="animation-delay:${i * 45}ms" x="${x.toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(bw / 2, 9)}" fill="url(#sl-gc)"/>`
        body += `<circle cx="${cx.toFixed(1)}" cy="${(y1 + bw / 2).toFixed(1)}" r="3" fill="#fff" opacity=".85"/>`
      })
    }
    const hits = keys.map((k, i) => `<rect class="hit" data-act="${nights.has(k) ? 'edit' : 'log'}" data-d="${k}" x="${(pl + cw * i).toFixed(1)}" y="0" width="${cw.toFixed(1)}" height="${H}" fill="transparent"/>`).join('')
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${view === 'dur' ? 'Hours slept, last 7 nights' : 'Bedtime to wake-up, last 7 nights'}">
<defs><linearGradient id="sl-gm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--ac2)"/><stop offset="1" style="stop-color:var(--ac)"/></linearGradient>
<linearGradient id="sl-gs" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--ac2)" stop-opacity=".55"/><stop offset="1" style="stop-color:var(--ac)" stop-opacity=".55"/></linearGradient>
<linearGradient id="sl-gc" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--ac)"/><stop offset=".6" style="stop-color:var(--ac2)"/><stop offset="1" style="stop-color:var(--wk)"/></linearGradient></defs>
${grid}${body}${xl}${hits}</svg>`
  }

  // ───────────────────────── main render ─────────────────────────
  function greeting() {
    const h = new Date().getHours()
    return h < 4 ? 'Still up?' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  }
  function renderAll(fresh) {
    if (!loaded) return
    today = todayKey()
    const top = scroller.scrollTop
    const all = sorted()
    const latest = all[0] || null
    const ws = weekStats()
    const st = streak()
    const compact = app.classList.contains('compact')
    const hourNow = new Date().getHours()
    let h = `<div class="hd"><div class="t"><div class="eyebrow">${ic(I.moon)}Sleep log</div><h1>${greeting()}</h1>
<div class="sub">${ws.avg != null ? `7-night avg <b>${hm(ws.avg)}</b>${st >= 2 ? ` · ${st}-night streak` : ''}` : esc(fmtLong.format(new Date()))}</div></div>
<button class="new" data-act="log" aria-label="Log a night">${ic(I.plus)}</button></div>`
    if (hasSamples()) h += `<div class="banner"><span>These are example nights so you can look around.</span><button class="ghost" data-act="clear-ex">Clear examples</button></div>`
    if (!latest) {
      h += `<div class="empty">${STARS}<div class="art"></div><h2>Your nights, at a glance</h2><p>Log when you went to bed and when you woke up — the dial makes it two taps.</p>
<div class="acts"><button class="cta" data-act="log">Log last night</button><button class="cta alt" data-act="example">Try an example</button></div></div>`
      if (!compact) h += `<div class="card">
<div class="ins"><div class="ico">${ic(I.moon)}</div><div class="tx"><b>Drag the moon and the sun</b><small>Bedtime and wake-up on a 24-hour dial</small></div></div>
<div class="ins"><div class="ico" style="color:var(--wk);background:color-mix(in srgb,var(--wk) 15%,transparent)">${ic(I.sun)}</div><div class="tx"><b>See your week in bars</b><small>Hours slept against your nightly goal</small></div></div>
<div class="ins"><div class="ico">${ic(I.wave)}</div><div class="tx"><b>Know your rhythm</b><small>7-day averages, sleep debt, consistency</small></div></div></div>`
    } else {
      if (!nights.has(today) && hourNow >= 4 && !compact) {
        h += `<div class="nudge"><div class="ico">${ic(I.sun)}</div><div class="tx"><b>How did you sleep?</b><small>Last night isn’t logged yet</small></div><button class="pill" data-act="log" data-d="${today}">Log it</button></div>`
      }
      h += heroHtml(latest)
    }
    if (latest && !compact) {
      const W = Math.max(260, Math.round((scroller.clientWidth || 358) - 32 - 28))
      h += `<div class="card"><div class="ch"><h3>Last 7 nights</h3><div class="seg" role="tablist"><button class="${view === 'dur' ? 'on' : ''}" data-view="dur" role="tab" aria-selected="${view === 'dur'}">Duration</button><button class="${view === 'sched' ? 'on' : ''}" data-view="sched" role="tab" aria-selected="${view === 'sched'}">Schedule</button></div></div>
<div class="chartbox${animateChart && !reduced ? ' anim' : ''}">${chartSvg(W)}</div>
<div class="legend">${view === 'dur' ? `<span><i class="sw"></i>Asleep</span><span><i class="ms"></i>Short of goal</span><span><i></i>Goal ${hm(goal)}</span>` : `<span><i class="sc"></i>Bedtime → wake-up</span><span><i></i>Average bedtime</span>`}</div></div>`
      animateChart = false
      const trend = ws.avg != null && ws.pavg != null ? ws.avg - ws.pavg : null
      const n7 = ws.list.length
      h += `<div class="stats">
<div class="st"><div class="k">${ic(I.moon)}Avg sleep</div><div class="v">${ws.avg != null ? hm(ws.avg) : '—'}</div><div class="s${trend == null ? '' : trend >= 0 ? ' g' : ' b'}">${trend == null ? `${n7} of 7 nights logged` : `${signHm(trend)} vs last week`}</div></div>
<div class="st"><div class="k">${ic(I.target)}${!n7 || Math.abs(ws.debt) < 5 ? 'Sleep balance' : ws.debt > 0 ? 'Sleep debt' : 'Surplus'}</div><div class="v">${!n7 ? '—' : Math.abs(ws.debt) < 5 ? 'Even' : hm(Math.abs(ws.debt))}</div><div class="s${ws.debt > 0 ? '' : ' g'}">${n7 ? `${ws.met}/${n7} ${n7 === 1 ? 'night' : 'nights'} on goal` : 'No nights this week'}</div></div>
<div class="st"><div class="k" style="color:var(--ac)">${ic(I.moon)}<span style="color:var(--mu)">Avg bedtime</span></div><div class="v">${ws.bed.mean != null ? esc(clock(Math.round(ws.bed.mean / 5) * 5)) : '—'}</div><div class="s">${ws.bed.sd != null && n7 >= 2 ? `Varies ±${Math.round(ws.bed.sd)} min` : 'Log a few nights'}</div></div>
<div class="st"><div class="k" style="color:var(--wk)">${ic(I.sun)}<span style="color:var(--mu)">Avg wake-up</span></div><div class="v">${ws.wake.mean != null ? esc(clock(Math.round(ws.wake.mean / 5) * 5)) : '—'}</div><div class="s">${ws.wake.sd != null && n7 >= 2 ? `Varies ±${Math.round(ws.wake.sd)} min` : 'Log a few nights'}</div></div></div>`
      const sd = ws.bed.sd
      const steady = sd == null || n7 < 2 ? null : sd <= 20 ? ['Very steady bedtime', 'Within about 20 minutes most nights'] : sd <= 45 ? ['Fairly steady bedtime', `Varies by about ${Math.round(sd)} minutes`] : ['Irregular bedtime', `Shifts by ${hm(sd)} — a fixed time helps`]
      h += `<div class="card">
${steady ? `<div class="ins"><div class="ico">${ic(I.wave)}</div><div class="tx"><b>${steady[0]}</b><small>${esc(steady[1])}</small></div></div>` : ''}
${ws.best ? `<div class="ins"><div class="ico" style="color:var(--wk);background:color-mix(in srgb,var(--wk) 15%,transparent)">${ic(I.star)}</div><div class="tx"><b>Best night: ${esc(fmtWd.format(parseKey(ws.best.d)))}, ${hm(durOf(ws.best))}</b><small>${esc(clock(ws.best.bed))} → ${esc(clock(ws.best.wake))}${ws.best.q ? ' · ' + QL[ws.best.q] : ''}</small></div></div>` : ''}
<div class="ins gr"><div class="ico">${ic(I.target)}</div><div class="tx"><b>Nightly goal</b><small>${st ? `${st}-night streak` : 'Solid bar = met'}</small></div><div class="goal"><button class="step" data-act="goal-" aria-label="Lower goal" ${goal <= 300 ? 'disabled' : ''}>${ic(I.minus)}</button><span class="gv">${hm(goal)}</span><button class="step" data-act="goal+" aria-label="Raise goal" ${goal >= 660 ? 'disabled' : ''}>${ic(I.plus)}</button></div></div></div>`
      const LIM = 10
      const shown = showAll ? all : all.slice(0, LIM)
      h += `<div class="sec"><h3>History</h3><small>${all.length} ${all.length === 1 ? 'night' : 'nights'}</small></div><div class="list">`
      for (const n of shown) {
        const d = durOf(n), b = norm(n.bed - 1080) / 1080, e = Math.min(1, (norm(n.bed - 1080) + d) / 1080)
        const k = parseKey(n.d)
        h += `<button class="row" data-act="edit" data-d="${n.d}"><span class="dt"><b>${esc(fmtWd.format(k))}</b><small>${esc(fmtMonD.format(k))}</small></span>
<span class="tl"><span class="tr"><u style="left:33.3%"></u><u style="left:66.6%"></u><i style="left:${(Math.min(b, 0.98) * 100).toFixed(1)}%;width:${(Math.max(0.02, e - Math.min(b, 0.98)) * 100).toFixed(1)}%"></i></span><span class="tt"><span>${esc(clock(n.bed))}</span><span>${esc(clock(n.wake))}</span></span></span>
<span class="dv"><b>${hm(d)}</b>${n.sample ? '<span class="ex">EXAMPLE</span>' : n.q ? dotsHtml(n.q) : ''}</span></button>`
      }
      if (all.length > LIM) h += `<button class="more${showAll ? ' up' : ''}" data-act="more">${showAll ? 'Show less' : `Show all ${all.length}`}${ic(I.chev)}</button>`
      h += `</div><div class="note">Timeline runs 6 PM → noon. Tap any night to edit it.</div>`
    }
    scroller.innerHTML = h
    scroller.scrollTop = fresh ? 0 : top
    const hero = scroller.querySelector('.hero')
    if (hero && fresh && latest) {
      const bs = hero.querySelectorAll('.dur b'), es = hero.querySelectorAll('.dur em')
      const d = durOf(latest)
      if (bs.length === 2) tweenDur(bs[0], es[0], d)
    }
  }

  // ───────────────────────── interactions (main) ─────────────────────────
  scroller.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act],[data-view]'); if (!t) return
    if (t.dataset.view) {
      if (t.dataset.view === view) return
      view = t.dataset.view; ctx.setState({ view }); animateChart = true; renderAll(false); return
    }
    const a = t.dataset.act
    if (a === 'retry') { scroller.innerHTML = '<div class="sk" style="height:236px;margin-top:40px;border-radius:26px"></div>'; load(); return }
    if (a === 'log') { openSheet(t.dataset.d || null); return }
    if (a === 'edit') { openSheet(t.dataset.d); return }
    if (a === 'more') { showAll = !showAll; ctx.setState({ all: showAll }); renderAll(false); return }
    if (a === 'goal-' || a === 'goal+') {
      goal = Math.max(300, Math.min(660, goal + (a === 'goal+' ? 15 : -15))); saveGoal(); renderAll(false); return
    }
    if (a === 'example') { seedExamples(); animateChart = true; renderAll(true); toast('Example nights added'); return }
    if (a === 'clear-ex') {
      const gone = [...nights.values()].filter((n) => n.sample)
      gone.forEach((n) => { nights.delete(n.d); del(n.d) })
      animateChart = true; renderAll(true)
      toast(`Cleared ${gone.length} example ${gone.length === 1 ? 'night' : 'nights'}`, () => { gone.forEach((n) => { nights.set(n.d, n); put(n) }); animateChart = true; renderAll(true) })
    }
  })

  // ───────────────────────── sheet: the dial ─────────────────────────
  let draft = null, editing = false, closeT = 0
  function defaults() {
    const ws = weekStats()
    const r5 = (m) => norm(Math.round(m / 5) * 5)
    return { bed: ws.bed.mean != null ? r5(ws.bed.mean) : 23 * 60, wake: ws.wake.mean != null ? r5(ws.wake.mean) : 7 * 60 }
  }
  function openSheet(d) {
    const key = d && validKey(d) ? d : today
    const ex = nights.get(key)
    editing = !!ex
    draft = ex ? { ...ex } : { d: key, ...defaults(), q: 0 }
    clearTimeout(closeT)
    hideToast()
    layer.classList.add('show')
    paintSheet()
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
    setTimeout(() => layer.classList.add('open'), 40)
    const on = sbody.querySelector('.chip.on'); if (on) { try { on.scrollIntoView({ inline: 'center', block: 'nearest' }) } catch {} }
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; draft = null; editing = false }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))

  const DC = 150, DR = 112, DSW = 34
  function dialSvg() {
    let ticks = ''
    for (let i = 0; i < 48; i++) {
      const m = i * 30, hr = i % 2 === 0, big = i % 12 === 0
      const [x1, y1] = pt(DC, big ? 82 : hr ? 85 : 88, m), [x2, y2] = pt(DC, 91, m)
      ticks += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--mu)" stroke-opacity="${big ? 0.9 : hr ? 0.5 : 0.25}" stroke-width="${big ? 2 : 1.3}" stroke-linecap="round"/>`
    }
    let labels = ''
    // 6 AM / 6 PM get a small sun / moon instead of words: the centre readout needs that width
    for (let hr = 0; hr < 24; hr += 2) {
      if (hr === 6 || hr === 18) continue
      const big = hr % 12 === 0
      const [x, y] = pt(DC, big ? 72 : 76, hr * 60)
      const t = big ? hourLbl(hr * 60).replace(' ', '\u2009') : String(hr % 12 || 12)
      labels += `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle" font-size="${big ? 11.5 : 11}" font-weight="${big ? 800 : 600}" fill="var(--${big ? 'tx' : 'mu'})">${esc(t)}</text>`
    }
    for (const [m, g] of [[360, I.sun], [1080, I.moon]]) {
      const [x, y] = pt(DC, 74, m)
      labels += `<g transform="translate(${(x - 7).toFixed(1)} ${(y - 7).toFixed(1)}) scale(.58)" fill="none" stroke="var(--${m === 360 ? 'wk' : 'ac'})" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" opacity=".85">${g}</g>`
    }
    return `<svg class="dial" viewBox="0 0 300 300" aria-label="Drag the moon to your bedtime and the sun to your wake-up time">
<defs><linearGradient id="sl-dg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="300" y2="300"><stop offset="0" style="stop-color:var(--ac)"/><stop offset=".55" style="stop-color:var(--ac2)"/><stop offset="1" style="stop-color:var(--wk)"/></linearGradient></defs>
<circle cx="${DC}" cy="${DC}" r="${DR}" fill="none" stroke="var(--sf2)" stroke-width="${DSW}"/>
${ticks}${labels}
<path class="arc" fill="none" stroke="url(#sl-dg)" stroke-width="${DSW - 6}" stroke-linecap="round"/>
<g class="hdl hb"><circle r="17" fill="var(--sf)" stroke="var(--ac)" stroke-width="2.5"/><g transform="translate(-9 -9) scale(.75)" fill="none" stroke="var(--ac)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${I.moon}</g></g>
<g class="hdl hw"><circle r="17" fill="var(--sf)" stroke="var(--wk)" stroke-width="2.5"/><g transform="translate(-9 -9) scale(.75)" fill="none" stroke="var(--wk)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${I.sun}</g></g>
<text x="${DC}" y="${DC - 24}" text-anchor="middle" fill="var(--mu)" font-size="11" font-weight="800" letter-spacing="1">ASLEEP</text>
<text class="cd" x="${DC}" y="${DC + 9}" text-anchor="middle" fill="var(--tx)" font-size="31" font-weight="800" letter-spacing="-1"></text>
<text class="cl" x="${DC}" y="${DC + 30}" text-anchor="middle" fill="var(--mu)" font-size="12" font-weight="750"></text>
</svg>`
  }
  function paintDial() {
    if (!draft) return
    const svg = sbody.querySelector('.dial'); if (!svg) return
    const d = durOf(draft)
    svg.querySelector('.arc').setAttribute('d', arcPath(DC, DR, draft.bed, draft.wake))
    const [bx, by] = pt(DC, DR, draft.bed), [wx, wy] = pt(DC, DR, draft.wake)
    svg.querySelector('.hb').setAttribute('transform', `translate(${bx.toFixed(1)} ${by.toFixed(1)})`)
    svg.querySelector('.hw').setAttribute('transform', `translate(${wx.toFixed(1)} ${wy.toFixed(1)})`)
    svg.querySelector('.cd').textContent = hm(d)
    const diff = d - goal
    const cl = svg.querySelector('.cl')
    cl.textContent = d < 60 ? 'Too short' : diff === 0 ? 'Right on goal' : diff > 0 ? `${signHm(diff)} vs goal` : `${hm(-diff)} under goal`
    cl.setAttribute('fill', d < 60 ? 'var(--short)' : diff >= 0 ? 'var(--good)' : 'var(--mu)')
    const rb = sbody.querySelector('.rd.b b'), rw = sbody.querySelector('.rd.w b')
    if (rb) rb.textContent = clock(draft.bed)
    if (rw) rw.textContent = clock(draft.wake)
    const sv = sbody.querySelector('.save'); if (sv) sv.disabled = d < 60
  }
  function paintSheet() {
    if (!draft) return
    const chips = Array.from({ length: 14 }, (_, i) => shiftKey(today, -i))
    sbody.innerHTML = `
<div class="shd"><b>${editing ? 'Edit night' : 'Log a night'}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<span class="lbl">Woke up on</span>
<div class="chips">${chips.map((k, i) => `<button class="chip${k === draft.d ? ' on' : ''}${nights.has(k) ? ' has' : ''}" data-day="${k}" aria-label="${esc(fmtLong.format(parseKey(k)))}"><small>${i === 0 ? 'Today' : esc(fmtWd.format(parseKey(k)))}</small><b>${parseKey(k).getDate()}</b></button>`).join('')}</div>
<div class="dialw">${dialSvg()}</div>
<div class="reads"><div class="rd b"><div class="k">${ic(I.moon)}Bedtime</div><div class="vv"><b></b><button class="nb" data-nudge="bed:-5" aria-label="Bedtime 5 minutes earlier">${ic(I.minus)}</button><button class="nb" data-nudge="bed:5" aria-label="Bedtime 5 minutes later">${ic(I.plus)}</button></div></div>
<div class="rd w"><div class="k">${ic(I.sun)}Wake-up</div><div class="vv"><b></b><button class="nb" data-nudge="wake:-5" aria-label="Wake-up 5 minutes earlier">${ic(I.minus)}</button><button class="nb" data-nudge="wake:5" aria-label="Wake-up 5 minutes later">${ic(I.plus)}</button></div></div></div>
<span class="lbl">How did you sleep?</span>
<div class="qs">${[1, 2, 3, 4, 5].map((q) => `<button class="q${draft.q === q ? ' on' : ''}" data-q="${q}">${dotsHtml(q)}${QL[q]}</button>`).join('')}</div>
<div class="serr"></div>
<div class="sact">${editing ? `<button class="del" data-s="delete">${ic(I.trash)}Delete</button>` : ''}<button class="save" data-s="save">${editing ? 'Save changes' : 'Save night'}</button></div>`
    sbody.scrollTop = 0
    fitDial()
    paintDial()
    bindDial()
  }
  // Short phones: shrink the dial (never below 200px) until the sheet fits without scrolling,
  // since the dial claims every touch that lands on it.
  function fitDial() {
    const svg = sbody.querySelector('.dial'); if (!svg || !layer.classList.contains('show')) return
    const over = sbody.scrollHeight - sbody.clientHeight
    if (over > 0) svg.style.width = Math.max(200, svg.getBoundingClientRect().width - over) + 'px'
  }
  function bindDial() {
    const svg = sbody.querySelector('.dial'); if (!svg) return
    let mode = null, anchor = 0, pid = null
    const minuteAt = (ev) => {
      const r = svg.getBoundingClientRect(), s = 300 / r.width
      const x = (ev.clientX - r.left) * s - DC, y = (ev.clientY - r.top) * s - DC
      return { m: norm(((Math.atan2(y, x) + Math.PI / 2) / (Math.PI * 2)) * 1440), dist: Math.hypot(x, y) }
    }
    const gap = (a, b) => { const d = norm(a - b); return Math.min(d, 1440 - d) }
    const snap = (m) => norm(Math.round(m / 5) * 5)
    svg.addEventListener('pointerdown', (ev) => {
      if (!draft) return
      const { m, dist } = minuteAt(ev)
      if (dist < 70 || dist > 150) return
      const gb = gap(m, draft.bed), gw = gap(m, draft.wake)
      const inside = norm(m - draft.bed) < durOf(draft)
      if (Math.min(gb, gw) <= 50) mode = gb <= gw ? 'bed' : 'wake'
      else if (inside) { mode = 'shift'; anchor = m }
      else mode = gb <= gw ? 'bed' : 'wake'
      pid = ev.pointerId
      try { svg.setPointerCapture(pid) } catch {}
      svg.querySelector(mode === 'wake' ? '.hw' : '.hb')?.classList.add('act')
      if (mode !== 'shift') { draft[mode] = snap(m); paintDial() }
      ev.preventDefault()
    })
    svg.addEventListener('pointermove', (ev) => {
      if (!mode || ev.pointerId !== pid || !draft) return
      const { m } = minuteAt(ev)
      if (mode === 'shift') {
        let dlt = norm(m - anchor); if (dlt > 720) dlt -= 1440
        const st = Math.round(dlt / 5) * 5
        if (st) { draft.bed = norm(draft.bed + st); draft.wake = norm(draft.wake + st); anchor = norm(anchor + st) }
      } else draft[mode] = snap(m)
      paintDial()
      ev.preventDefault()
    })
    const up = (ev) => { if (ev.pointerId !== pid) return; mode = null; pid = null; svg.querySelectorAll('.hdl').forEach((h) => h.classList.remove('act')) }
    svg.addEventListener('pointerup', up)
    svg.addEventListener('pointercancel', up)
  }
  sbody.addEventListener('click', (e) => {
    if (!draft) return
    const b = e.target.closest('button'); if (!b) return
    if (b.dataset.day) {
      const k = b.dataset.day, ex = nights.get(k)
      if (ex) { draft = { ...ex }; editing = true } else { draft = { ...draft, d: k, q: editing ? 0 : draft.q, sample: undefined }; if (editing) Object.assign(draft, defaults()); editing = false }
      const keep = sbody.querySelector('.chips')?.scrollLeft || 0
      paintSheet()
      const c = sbody.querySelector('.chips'); if (c) c.scrollLeft = keep
      return
    }
    if (b.dataset.nudge) { const [f, v] = b.dataset.nudge.split(':'); draft[f] = norm(draft[f] + Number(v)); paintDial(); return }
    if (b.dataset.q) { const q = Number(b.dataset.q); draft.q = draft.q === q ? 0 : q; sbody.querySelectorAll('.q').forEach((x) => x.classList.toggle('on', Number(x.dataset.q) === draft.q)); return }
    const s = b.dataset.s
    if (s === 'close') { closeSheet(); return }
    if (s === 'delete' && editing) {
      const old = nights.get(draft.d); if (!old) { closeSheet(); return }
      nights.delete(old.d); del(old.d); closeSheet(); animateChart = true; renderAll(false)
      toast(`Deleted ${fmtMed.format(parseKey(old.d))}`, () => { nights.set(old.d, old); put(old); animateChart = true; renderAll(false) })
      return
    }
    if (s === 'save') {
      const d = durOf(draft)
      if (d < 60) { sbody.querySelector('.serr').textContent = 'That’s under an hour — check the times.'; return }
      const n = sanitize({ d: draft.d, bed: draft.bed, wake: draft.wake, q: draft.q, at: Date.now() })
      if (!n) return
      const before = streak()
      nights.set(n.d, n); put(n)
      const isLatest = sorted()[0]?.d === n.d
      closeSheet(); animateChart = true; renderAll(isLatest)
      const met = d >= goal, st = streak()
      toast(met ? (st >= 2 && st > before ? `${st}-night streak · ${hm(d)}` : `Goal met · ${hm(d)}`) : `Saved · ${hm(d)}`)
      if (met && isLatest) {
        const ring = scroller.querySelector('.hero .ring'), ar = app.getBoundingClientRect()
        const r = ring ? ring.getBoundingClientRect() : null
        setTimeout(() => starBurst(r ? r.left - ar.left + r.width / 2 : ar.width / 2, r ? r.top - ar.top + r.height / 2 : 160), 260)
      }
    }
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar or the sheet header (the dial owns its own drags)
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const start = (e) => {
      if (!e.target.closest('.grab,.shd,.lbl')) return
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
      if (dy > 110 || (dy > 40 && v > 0.6)) closeSheet()
      else panel.style.transform = ''
    }
    panel.addEventListener('touchstart', start, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', end)
    grab.addEventListener('click', closeSheet)
  }

  // ───────────────────────── clock: day / greeting rollover ─────────────────────────
  let tick = 0, lastStamp = ''
  const stamp = () => todayKey() + '|' + greeting()
  function startTick() {
    clearInterval(tick)
    lastStamp = stamp()
    tick = setInterval(() => { if (ctx.paused) return; const s = stamp(); if (s !== lastStamp) { lastStamp = s; if (!draft) renderAll(false) } }, 60000)
  }
  startTick()
  cleanups.push(() => clearInterval(tick))
  const offPause = ctx.onPause?.(() => { clearInterval(tick); tick = 0; cancelAnimationFrame(raf); raf = 0 })
  const offResume = ctx.onResume?.(() => { startTick(); if (loaded && stamp() !== lastStamp && !draft) renderAll(false); kick() })
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); if (loaded) renderAll(false) })
  cleanups.push(() => { try { offPause?.() } catch {} try { offResume?.() } catch {} try { offTheme?.() } catch {} })

  // ───────────────────────── go ─────────────────────────
  await load()
}
