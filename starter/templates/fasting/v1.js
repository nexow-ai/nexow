// nexow:mobile-ready
// Fasting Timer — intermittent fasting from dusk to dawn. Pick a plan (12:12 … 20:4, one meal
// a day, 36 h or a custom length), tap Start, and a sky-coloured ring fills from night violet to
// sunrise amber as the hours pass, with the typical milestones of a fast marked on it. Between
// fasts the ring turns into a sunlit eating-window clock. History, a 7-day chart, streak and
// averages are computed on the device.
//
// STORAGE (ctx.store, one key per fast so two devices never clobber each other)
//   fast:<id> -> { id, start (ms), end (ms|null while running), goal (hours), plan (key),
//                  sample? (true on the first-run examples) }
//   prefs     -> { plan, custom }   the chosen plan and the custom length (hours)
//   meta      -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI prefs only: all (history expanded), party ({ id: 1 } so the goal confetti
// fires once per fast).
// The timer stores the START TIMESTAMP and derives everything from Date.now(), so it stays
// exact across pauses, backgrounding and reloads. Nothing here touches the network.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('fsw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })

  // ───────────────────────── colour ─────────────────────────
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
  let V = {}
  // The fasting ring runs night → dusk → sunrise. The eating window is sunlit gold.
  const RING_L = ['#5b4cf0', '#a347dc', '#ec5b86', '#f59a2f']
  const RING_D = ['#7f74ff', '#c06cf0', '#ff7aa0', '#ffb44f']
  const ring = () => (dark ? RING_D : RING_L)
  const ringAt = (t) => {
    const r = ring(), x = Math.max(0, Math.min(1, t)) * (r.length - 1), i = Math.min(r.length - 2, Math.floor(x))
    return mix(r[i], r[i + 1], x - i)
  }
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#a99bff' : '#5b3fd9'
    const bg = dark ? mix(bg0, '#1c1340', 0.28) : mix(bg0, '#efeafd', 0.7)
    V = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.055) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.07),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.46),
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#ffffff', '#2a1a66', 0.11),
      '--ac': ac,
      '--ac-soft': dark ? mix(bg, ac, 0.22) : mix('#ffffff', ac, 0.11),
      '--ac-ink': dark ? '#140b33' : '#ffffff',
      '--sun': dark ? '#ffc35c' : '#e08a12',
      '--ok': dark ? '#5ee0a0' : '#0f9f62',
      '--del': dark ? '#f87171' : '#dc2626',
      '--track': dark ? mix(bg, tx, 0.1) : mix('#ffffff', '#2a1a66', 0.08),
      '--shadow': dark ? 'none' : '0 1px 2px rgba(40,20,110,.05), 0 10px 28px rgba(40,20,110,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(20,10,60,.3)',
      '--r0': ring()[0], '--r1': ring()[1], '--r2': ring()[2], '--r3': ring()[3]
    }
    for (const k in V) app.style.setProperty(k, V[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const nf1 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1 })
  const pad = (n) => String(n).padStart(2, '0')
  const DPR = () => Math.max(1, Math.min(2, window.devicePixelRatio || 1))
  const H = 36e5
  const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
  const midnight = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const addDays = (ms, n) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime() }
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtHour = new Intl.DateTimeFormat(LOC, { hour: 'numeric' })
  const shortT = (ms) => (new Date(ms).getMinutes() ? fmtTime : fmtHour).format(ms)
  const fmtWk = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtNarrow = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` }
  const hm = (ms) => {
    const m = Math.max(0, Math.round(ms / 6e4)), h = Math.floor(m / 60), r = m % 60
    return h ? (r ? `${h}h ${r}m` : `${h}h`) : `${r}m`
  }
  function dayWord(ms, now) {
    const d = Math.round((midnight(ms) - midnight(now)) / 864e5)
    if (d === 0) return 'Today'
    if (d === -1) return 'Yesterday'
    if (d === 1) return 'Tomorrow'
    if (d > -7 && d < 0) return fmtWk.format(ms)
    return fmtMed.format(ms)
  }
  const when = (ms, now) => `${dayWord(ms, now)}, ${fmtTime.format(ms)}`
  const toInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` }
  const fromInput = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(s || ''))
    if (!m) return NaN
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime()
  }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    chev: '<path d="M8 10l4 4 4-4"/>',
    pen: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
    flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.3 2.4-5.4 3.7-8 .3 1.7 1.2 2.9 2.4 3.6.2-2.8 1.5-5 3.4-6.9.2 2.6 1.4 4.2 2.6 5.8 1 1.4 1.9 3 1.9 5.3C19.5 18.4 16.3 21 12 21z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>'
  }

  // ───────────────────────── plans & milestones ─────────────────────────
  const PLANS = [
    { k: '12:12', h: 12, n: 'Circadian', d: 'A steady overnight rhythm' },
    { k: '14:10', h: 14, n: 'Gentle', d: 'An easy step up' },
    { k: '16:8', h: 16, n: 'Classic', d: 'The most popular daily fast' },
    { k: '18:6', h: 18, n: 'Advanced', d: 'A longer daily fast' },
    { k: '20:4', h: 20, n: 'Warrior', d: 'One short eating window' },
    { k: 'OMAD', h: 23, n: 'One meal', d: 'One meal a day, 23:1' },
    { k: '36h', h: 36, n: 'Extended', d: 'A day and a half — plan ahead' }
  ]
  const PLAN = Object.fromEntries(PLANS.map((p) => [p.k, p]))
  const planLabel = (k, h) => (PLAN[k] ? PLAN[k].k : `${h}h`)
  const MILES = [
    { h: 0, t: 'Digesting', d: 'Running on energy from your last meal.' },
    { h: 4, t: 'Blood sugar settles', d: 'Insulin drifts back toward baseline.' },
    { h: 8, t: 'Running on reserves', d: 'Stored glycogen becomes a main fuel.' },
    { h: 12, t: 'Fat burning ramps up', d: 'Your body leans more on stored fat.' },
    { h: 16, t: 'Deep fat burning', d: 'A common goal for a daily fast.' },
    { h: 18, t: 'Ketosis may begin', d: 'Ketone levels can start to rise.' },
    { h: 24, t: 'Autophagy', d: 'Cell clean-up is thought to pick up.' },
    { h: 36, t: 'Extended fast', d: 'Hydrate well and listen to your body.' }
  ]
  const stageAt = (h) => { let s = MILES[0]; for (const m of MILES) if (h >= m.h) s = m; return s }
  const nextStage = (h) => MILES.find((m) => m.h > h) || null

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'fs-app'
  app.innerHTML = `
<style>
#root.fsw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.fsw>#fs-app{overflow:hidden!important;min-height:0}
#fs-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#fs-app *{box-sizing:border-box}
#root #fs-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent}
#root #fs-app svg{max-height:none!important}
#root #fs-app canvas{max-width:none!important;max-height:none!important}
#root #fs-app :is(h1,h2,p,label,li){overflow-wrap:normal}
#fs-app .ic{width:20px;height:20px;flex:none}
#fs-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#fs-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#fs-app .hd .t{flex:1;min-width:0}
#fs-app .eyebrow{font-size:13px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fs-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #fs-app .plan{height:44px;padding:0 12px 0 16px;border-radius:22px;display:flex;align-items:center;gap:4px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:16px;font-weight:800;flex:none;margin-bottom:1px}
#fs-app .plan .ic{width:18px;height:18px;color:var(--mu)}
#root #fs-app :is(.plan,.cta,.ghost,.pc,.qd,.row,.save,.del,.iconbtn,.step,.edit,.tryex,.more,.addp,.clr):active{transform:scale(.96)}
/* hero: a sky that brightens toward sunrise as the fast progresses */
#fs-app .hero{position:relative;margin-top:14px;border-radius:28px;padding:18px 16px 16px;overflow:hidden;border:var(--border);box-shadow:var(--shadow);background:linear-gradient(180deg,var(--sky0),var(--sky1));transition:background .6s}
#fs-app .hero::before{content:"";position:absolute;left:-20%;right:-20%;bottom:-48%;height:80%;border-radius:50%;background:radial-gradient(closest-side,var(--glow),transparent);opacity:var(--glowA);pointer-events:none;transition:opacity .6s}
#fs-app .hero .stars{position:absolute;inset:0;pointer-events:none;opacity:var(--starA);background-image:radial-gradient(1.2px 1.2px at 12% 18%,#fff 60%,transparent),radial-gradient(1px 1px at 28% 8%,#fff 60%,transparent),radial-gradient(1.4px 1.4px at 84% 14%,#fff 60%,transparent),radial-gradient(1px 1px at 70% 30%,#fff 60%,transparent),radial-gradient(1px 1px at 92% 44%,#fff 60%,transparent),radial-gradient(1.2px 1.2px at 6% 52%,#fff 60%,transparent),radial-gradient(1px 1px at 46% 5%,#fff 60%,transparent)}
#fs-app .hero>*{position:relative}
#fs-app .ringw{position:relative;margin:0 auto;display:grid;place-items:center}
#fs-app .ringw canvas{display:block}
#fs-app .ctr{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;pointer-events:none}
#fs-app .ctr .lb{font-size:12.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--hl);display:flex;align-items:center;gap:5px}
#fs-app .ctr .lb .ic{width:15px;height:15px}
#fs-app .ctr .big{font-size:42px;font-weight:800;letter-spacing:-.03em;line-height:1.05;margin-top:4px;white-space:nowrap}
#fs-app .ctr .big.sm{font-size:38px}
#fs-app .ctr .s1{margin-top:4px;font-size:14.5px;font-weight:650;color:var(--mu);white-space:nowrap}
#fs-app .ctr .pct{margin-top:8px;font-size:13px;font-weight:800;padding:3px 10px;border-radius:12px;background:color-mix(in srgb,var(--hl) 14%,transparent);color:var(--hl);white-space:nowrap}
#fs-app .ctr .pct.ok{background:color-mix(in srgb,var(--ok) 15%,transparent);color:var(--ok)}
#fs-app .times{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
#root #fs-app .tc{min-width:0;padding:10px 12px;border-radius:18px;background:color-mix(in srgb,var(--sf) 72%,transparent);text-align:left}
#root #fs-app .tc.edit{display:block;width:100%}
#fs-app .tc small{white-space:nowrap;overflow:hidden;display:flex;align-items:center;gap:4px;font-size:11.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#fs-app .tc small .ic{width:13px;height:13px;color:var(--ac)}
#fs-app .tc i{display:block;font-style:normal;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fs-app .tc b{display:block;margin-top:2px;font-size:17px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fs-app .stage{display:flex;align-items:center;gap:10px;margin-top:8px;padding:10px 12px;border-radius:18px;background:color-mix(in srgb,var(--sf) 72%,transparent)}
#fs-app .stage .sd{width:32px;height:32px;border-radius:50%;display:grid;place-items:center;flex:none;color:#fff;background:linear-gradient(135deg,var(--r1),var(--r3))}
#fs-app .stage .sd .ic{width:17px;height:17px}
#fs-app .stage .sx{min-width:0;flex:1}
#fs-app .stage b{display:block;font-size:15px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fs-app .stage span{display:block;font-size:13px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fs-app .acts{display:flex;gap:8px;margin-top:12px}
#root #fs-app .cta{flex:1;height:54px;border-radius:27px;font-size:17px;font-weight:800;color:#fff;background:linear-gradient(100deg,var(--r0),var(--r2) 70%,var(--r3));box-shadow:0 8px 22px color-mix(in srgb,var(--r1) 34%,transparent);display:flex;align-items:center;justify-content:center;gap:8px}
#root #fs-app .cta.end{background:var(--tx);color:var(--bg);box-shadow:none}
#root #fs-app .ghost{height:54px;padding:0 18px;border-radius:27px;font-size:15px;font-weight:750;background:color-mix(in srgb,var(--sf) 80%,transparent);color:var(--tx);display:flex;align-items:center;gap:6px}
#fs-app .ghost .ic{width:18px;height:18px;color:var(--ac)}
/* banner */
#fs-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);color:var(--tx);font-size:13.5px;font-weight:600}
#fs-app .banner p{margin:0;flex:1;min-width:0}
#fs-app .banner p b{color:var(--ac)}
#root #fs-app .clr{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:800;font-size:14px;flex:none}
/* stats */
#fs-app .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:14px}
#fs-app .st{min-width:0;padding:12px 12px 11px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:fs-in .45s both}
#fs-app .st small{display:block;font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fs-app .st b{display:block;margin-top:3px;font-size:24px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#fs-app .st b u{text-decoration:none;font-size:14px;font-weight:700;color:var(--mu);margin-left:2px}
#fs-app .st i{display:block;font-style:normal;font-size:12px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* sections */
#fs-app .sec{margin-top:22px}
#fs-app .sh{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 4px 8px}
#fs-app .sh h2{margin:0;font-size:19px;font-weight:800;letter-spacing:-.01em}
#fs-app .sh span{font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap}
#fs-app .card{background:var(--sf);border-radius:24px;border:var(--border);box-shadow:var(--shadow);padding:14px}
#root #fs-app .addp{height:36px;padding:0 12px;border-radius:18px;background:var(--ac-soft);color:var(--ac);font-weight:800;font-size:13.5px;display:flex;align-items:center;gap:4px}
#fs-app .addp .ic{width:16px;height:16px}
#fs-app .chart svg{display:block;width:100%;height:auto;overflow:visible}
#fs-app .legend{display:flex;gap:14px;margin-top:6px;font-size:12px;color:var(--mu);font-weight:600}
#fs-app .legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
/* milestones */
#fs-app .miles{position:relative;padding:4px 2px}
#fs-app .ml{position:relative;display:flex;gap:12px;padding:8px 0;animation:fs-in .4s both}
#fs-app .ml::before{content:"";position:absolute;left:15px;top:38px;bottom:-8px;width:2px;background:var(--track);border-radius:1px}
#fs-app .ml:last-child::before{display:none}
#fs-app .ml.done::before{background:linear-gradient(var(--mc),var(--mc2))}
#fs-app .ml .dot{width:32px;height:32px;border-radius:50%;flex:none;display:grid;place-items:center;font-size:11.5px;font-weight:800;background:var(--sf2);color:var(--mu);border:2px solid var(--track)}
#fs-app .ml.done .dot{background:var(--mc);border-color:var(--mc);color:#fff}
#fs-app .ml.done .dot .ic{width:16px;height:16px;stroke-width:3}
#fs-app .ml.now .dot{animation:fs-pop .5s cubic-bezier(.3,1.6,.5,1) both;box-shadow:0 0 0 5px color-mix(in srgb,var(--mc) 22%,transparent)}
#fs-app .ml .mx{min-width:0;flex:1;padding-top:1px}
#fs-app .ml b{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;font-size:15px;font-weight:750}
#fs-app .ml b em{font-style:normal;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;padding:2px 7px;border-radius:9px;background:color-mix(in srgb,var(--mc) 16%,transparent);color:var(--mc)}
#fs-app .ml span{display:block;font-size:13px;color:var(--mu);font-weight:550}
#fs-app .ml .mh{font-size:13px;font-weight:750;color:var(--mu);white-space:nowrap;padding-top:2px}
#fs-app .ml.goal .dot{border-style:dashed;border-color:var(--ac);color:var(--ac)}
#fs-app .ml.goal.done .dot{border-style:solid;border-color:var(--mc);color:#fff}
#fs-app .note{margin:14px 6px 0;font-size:12px;color:var(--mu);text-align:center;font-weight:550}
/* history */
#fs-app .hist{display:flex;flex-direction:column;gap:2px}
#root #fs-app .row{display:flex;align-items:center;gap:12px;width:100%;min-height:62px;padding:8px 6px;border-radius:16px;text-align:left;animation:fs-in .4s both}
#fs-app .row .mini{width:40px;height:40px;flex:none}
#fs-app .row .rx{min-width:0;flex:1}
#fs-app .row b{display:flex;align-items:center;gap:8px;font-size:16px;font-weight:750;white-space:nowrap}
#fs-app .row .rp{width:16px;height:16px;color:var(--mu);opacity:.6}
#fs-app .row span{display:block;font-size:13px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fs-app .row .tag{font-style:normal;font-size:11.5px;font-weight:800;padding:2px 8px;border-radius:9px;background:var(--sf2);color:var(--mu);flex:none}
#fs-app .row .tag.ex{background:var(--ac-soft);color:var(--ac)}
#fs-app .row+.row{border-top:1px solid var(--track);border-radius:0 0 16px 16px}
#root #fs-app .more{width:100%;height:44px;margin-top:4px;border-radius:14px;font-weight:750;font-size:14px;color:var(--ac);display:flex;align-items:center;justify-content:center;gap:4px}
#fs-app .more .ic{width:18px;height:18px;transition:transform .25s}
#fs-app .more.open .ic{transform:rotate(180deg)}
#fs-app .empty{text-align:center;padding:18px 10px 8px}
#fs-app .empty b{display:block;font-size:16.5px;font-weight:800}
#fs-app .empty p{margin:4px 0 14px;color:var(--mu);font-size:14px}
#root #fs-app .tryex{height:44px;padding:0 18px;border-radius:22px;background:var(--ac-soft);color:var(--ac);font-weight:800;font-size:15px}
/* skeleton / error */
#fs-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:fs-sh 1.2s linear infinite;border-radius:18px}
#fs-app .err{margin-top:30px;padding:24px;text-align:center;background:var(--sf);border-radius:24px;border:var(--border);box-shadow:var(--shadow)}
#fs-app .err b{display:block;font-size:18px}
#fs-app .err p{color:var(--mu);margin:6px 0 16px}
#root #fs-app .err .cta{width:100%;flex:none}
/* sheet */
#fs-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #fs-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#fs-app .layer.show{display:block}
#fs-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#fs-app .layer.open .scrim{opacity:1}
#root #fs-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:92%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#root #fs-app .layer.open .panel{transform:translateY(0)}
#root #fs-app .panel.drag{transition:none}
#fs-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#fs-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#fs-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain;min-height:0}
#fs-app .shd{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}
#fs-app .shd b{font-size:20px;font-weight:800}
#root #fs-app .iconbtn{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;color:var(--mu);background:var(--sf2)}
#fs-app .lbl{display:block;margin:14px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#root #fs-app .fld{width:100%;height:52px;min-height:0;border:1.5px solid var(--hair);border-radius:16px;padding:0 14px;background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:650;outline:0;user-select:text;-webkit-user-select:text;-webkit-appearance:none;appearance:none;display:block}
#root #fs-app .fld:focus{border-color:var(--ac);box-shadow:0 0 0 4px var(--ac-soft)}
#fs-app .qds{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
#fs-app .qds::-webkit-scrollbar{display:none}
#root #fs-app .qd{height:36px;padding:0 13px;border-radius:18px;background:var(--sf2);font-size:14px;font-weight:700;color:var(--tx);flex:none;transition:background .15s,color .15s}
#root #fs-app .qd.on{background:var(--ac);color:var(--ac-ink)}
#fs-app .prev{display:flex;align-items:center;gap:12px;margin-top:6px;padding:14px 16px;border-radius:20px;color:#fff;background:linear-gradient(110deg,var(--r0),var(--r2) 75%,var(--r3))}
#fs-app .prev .ic{width:26px;height:26px;flex:none}
#fs-app .prev div{flex:1;min-width:0}
#fs-app .prev small{display:block;font-size:12.5px;font-weight:700;opacity:.86}
#fs-app .prev b{display:block;font-size:24px;font-weight:850;letter-spacing:-.02em;white-space:nowrap}
#fs-app .prev.bad{background:var(--sf2);color:var(--mu)}
#fs-app .pcs{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#root #fs-app .pc{display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-start;width:100%;min-height:86px;padding:12px 14px;border-radius:20px;text-align:left;background:var(--bg);border:2px solid transparent;white-space:normal}
#root #fs-app .pc.on{border-color:var(--ac);background:var(--ac-soft)}
#fs-app .pc b{display:block;font-size:22px;font-weight:850;letter-spacing:-.02em}
#fs-app .pc strong{display:block;font-size:14px;font-weight:750;margin-top:1px}
#fs-app .pc span{display:block;font-size:12.5px;color:var(--mu);font-weight:550;line-height:1.3}
#fs-app .custom{display:flex;align-items:center;gap:10px;margin-top:8px;padding:10px 12px;border-radius:20px;background:var(--bg);border:2px solid transparent}
#fs-app .custom.on{border-color:var(--ac);background:var(--ac-soft)}
#fs-app .custom .cx{flex:1;min-width:0}
#fs-app .custom .cx b{display:block;font-size:22px;font-weight:850}
#fs-app .custom .cx span{display:block;font-size:12.5px;color:var(--mu);font-weight:600}
#root #fs-app .step{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf);color:var(--ac);flex:none;box-shadow:var(--shadow);border:var(--border)}
#fs-app .sact{position:sticky;bottom:0;z-index:2;display:flex;gap:10px;margin-top:8px;padding:12px 0 4px;background:var(--sf);box-shadow:-18px 0 0 var(--sf),18px 0 0 var(--sf)}
#root #fs-app .del{height:52px;padding:0 18px;border-radius:26px;color:var(--del);background:color-mix(in srgb,var(--del) 11%,transparent);font-weight:750;font-size:15px;display:flex;align-items:center;gap:6px}
#root #fs-app .save{flex:1;height:52px;border-radius:26px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16.5px;transition:opacity .2s}
#root #fs-app .save[disabled]{opacity:.45}
#fs-app .serr{min-height:18px;margin-top:10px;font-size:13px;color:var(--del);text-align:center;font-weight:600}
/* toast + fx */
#root #fs-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:#17112e;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #fs-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#fs-app .toast span{overflow:hidden;text-overflow:ellipsis}
#root #fs-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#c9bfff;font-weight:750}
#root #fs-app .toast.noact button{display:none}
#root #fs-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;pointer-events:none;z-index:25}
/* compact card */
#fs-app.compact .scroll{padding:10px 12px 12px}
#fs-app.compact .hd{padding:0}
#fs-app.compact h1{font-size:22px}
#fs-app.compact .eyebrow{font-size:11px}
#root #fs-app.compact .plan{height:36px;font-size:14px;padding:0 8px 0 12px}
#root #fs-app.compact :is(.times,.stage,.banner,.ghost){display:none}
#fs-app.compact .hero{margin-top:10px;padding:12px;border-radius:24px;display:grid;grid-template-columns:auto 1fr;gap:4px 14px;align-items:center}
#fs-app.compact .ringw{margin:0;grid-row:span 2}
#fs-app.compact .ctr .big,#fs-app.compact .ctr .big.sm{font-size:21px}
#fs-app.compact .ctr .lb,#fs-app.compact .cta .ic{display:none}
#fs-app.compact .ctr .s1,#fs-app.compact .ctr .pct{display:none}
#fs-app.compact .side{display:block}
#fs-app .side{display:none;min-width:0}
#fs-app .side b{display:block;font-size:17px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fs-app .side span{display:block;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fs-app.compact .acts{margin-top:0;align-self:end}
#root #fs-app.compact .cta{height:44px;font-size:15px}
#fs-app.calm :is(.st,.ml,.row,.chart rect){animation:none!important}
@keyframes fs-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes fs-pop{0%{transform:scale(.6)}100%{transform:scale(1)}}
@keyframes fs-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes fs-glow{0%,100%{opacity:.55}50%{opacity:1}}
@media (prefers-reduced-motion:reduce){#fs-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Fasting"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  let loaded = false
  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520) }
  sizeCheck()
  let lastW = app.clientWidth
  try {
    const ro = new ResizeObserver(() => {
      const was = app.classList.contains('compact'); sizeCheck()
      if (!loaded) return
      if (was !== app.classList.contains('compact') || Math.abs(app.clientWidth - lastW) > 8) { lastW = app.clientWidth; renderAll(false) }
    })
    ro.observe(app); cleanups.push(() => ro.disconnect())
  } catch {}

  // skeleton — painted before the first await (and again on Retry)
  const skeleton = () => { scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:150px;height:12px;border-radius:6px"></div><div class="sk" style="width:170px;height:34px;border-radius:10px;margin-top:8px"></div></div><div class="sk" style="width:84px;height:44px;border-radius:22px"></div></div>
<div class="sk" style="height:470px;margin-top:14px;border-radius:28px"></div>
<div class="stats">${'<div class="sk" style="height:80px;border-radius:20px"></div>'.repeat(3)}</div>` }
  skeleton()

  // ───────────────────────── one rAF loop (ring tween + confetti) ─────────────────────────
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

  let fxCanvas = null
  function confetti(x, y) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, Hh = app.clientHeight, dpr = DPR()
    fxCanvas.width = W * dpr; fxCanvas.height = Hh * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = [...ring(), '#ffffff']
    const ps = Array.from({ length: 110 }, () => {
      const a = Math.random() * Math.PI * 2, v = 3 + Math.random() * 7
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 3, r: 3 + Math.random() * 4, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: pal[(Math.random() * pal.length) | 0], life: 1, sq: Math.random() < 0.5 }
    })
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(2.2, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, Hh)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vy += 0.22 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= 0.009 * dt
          if (p.y > Hh + 20) p.life = 0
          if (p.life <= 0) continue
          alive++
          g.save(); g.globalAlpha = Math.min(1, p.life * 1.6); g.translate(p.x, p.y); g.rotate(p.rot); g.fillStyle = p.c
          if (p.sq) g.fillRect(-p.r, -p.r * 0.45, p.r * 2, p.r * 0.9); else { g.beginPath(); g.arc(0, 0, p.r * 0.7, 0, 6.283); g.fill() }
          g.restore()
        }
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, Hh) }
    })
    kick()
  }

  // ───────────────────────── state ─────────────────────────
  const fasts = new Map()
  const st = ctx.state || {}
  let showAll = !!st.all
  let party = st.party && typeof st.party === 'object' ? st.party : {}
  let prefs = { plan: '16:8', custom: 16 }
  let seeded = false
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

  const put = (f) => Promise.resolve().then(() => ctx.store.put('fast:' + f.id, f)).catch(() => toast('Couldn’t save — check your connection'))
  const del = (id) => Promise.resolve().then(() => ctx.store.delete('fast:' + id)).catch(() => toast('Couldn’t delete — check your connection'))
  const putPrefs = () => Promise.resolve().then(() => ctx.store.put('prefs', prefs)).catch(() => toast('Couldn’t save your plan'))

  const goalOfPrefs = () => (PLAN[prefs.plan] ? PLAN[prefs.plan].h : prefs.custom)
  function sanitize(v) {
    if (!v || typeof v !== 'object' || !v.id) return null
    const start = Number(v.start), end = v.end == null ? null : Number(v.end)
    if (!isFinite(start) || start <= 0 || (end != null && (!isFinite(end) || end <= start))) return null
    const goal = Math.max(1, Math.min(96, Number(v.goal) || 16))
    return { id: String(v.id), start, end, goal, plan: typeof v.plan === 'string' ? v.plan.slice(0, 8) : `${goal}h`, sample: !!v.sample }
  }
  const active = () => { let a = null; for (const f of fasts.values()) if (f.end == null && (!a || f.start > a.start)) a = f; return a }
  const done = () => [...fasts.values()].filter((f) => f.end != null).sort((a, b) => b.end - a.end)
  const hasSamples = () => [...fasts.values()].some((f) => f.sample)

  function samples() {
    const now = Date.now(), t0 = midnight(now)
    // Evening starts, morning/noon ends; one shy of its goal so the chart tells a story.
    const plan = [[-6, 20.25, 16.4], [-5, 19.75, 17.2], [-4, 21.5, 14.6], [-3, 20, 16.8], [-2, 19.5, 18.3], [-1, 20.5, 16.1]]
    const out = plan.map(([d, sh, dur]) => {
      const start = addDays(t0, d - 1) + sh * H
      return { id: 'ex' + uid(), start: Math.round(start), end: Math.round(start + dur * H), goal: 16, plan: '16:8', sample: true }
    })
    out.push({ id: 'ex' + uid(), start: now - (11 * H + 23 * 6e4 + 12e3), end: null, goal: 16, plan: '16:8', sample: true })
    return out
  }
  function seedExamples() {
    const running = !!active()
    for (const f of samples()) { if (running && f.end == null) continue; fasts.set(f.id, f); put(f) }
  }

  // ───────────────────────── load ─────────────────────────
  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    fasts.clear()
    seeded = false
    for (const r of rows || []) {
      const k = String(r?.key || '')
      if (k === 'meta') { seeded = !!r.value?.seeded; continue }
      if (k === 'prefs') {
        const p = r.value || {}
        prefs = { plan: PLAN[p.plan] || p.plan === 'custom' ? p.plan : '16:8', custom: Math.max(1, Math.min(72, Math.round(Number(p.custom) || 16))) }
        continue
      }
      if (!k.startsWith('fast:')) continue
      const f = sanitize(r.value)
      if (f) fasts.set(f.id, f)
    }
    if (!seeded && !fasts.size) seedExamples()
    if (!seeded) { seeded = true; Promise.resolve().then(() => ctx.store.put('meta', { seeded: true })).catch(() => {}) }
    loaded = true
    renderAll(true)
    startTick()
  }
  function showError(e) {
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(Date.now()))}</div><h1>Fasting</h1></div></div>
<div class="err"><b>Couldn’t load your fasts</b><p>${esc(e?.message || 'Something went wrong.')}</p><button class="cta" data-act="retry">Retry</button></div>`
  }

  // ───────────────────────── derived numbers ─────────────────────────
  const met = (f) => f.end - f.start >= f.goal * H - 6e4
  function streak(now) {
    const days = new Set(done().filter(met).map((f) => dayKey(f.end)))
    let d = midnight(now), n = 0
    if (!days.has(dayKey(d))) d = addDays(d, -1)
    while (days.has(dayKey(d))) { n++; d = addDays(d, -1) }
    return n
  }
  function week(now) {
    const out = []
    const a = active()
    for (let i = 6; i >= 0; i--) {
      const d0 = addDays(midnight(now), -i), d1 = addDays(d0, 1)
      let best = null
      for (const f of fasts.values()) if (f.end != null && f.end >= d0 && f.end < d1 && (!best || f.end - f.start > best.end - best.start)) best = f
      const live = i === 0 && a ? (now - a.start) / H : 0
      out.push({ d0, h: best ? (best.end - best.start) / H : 0, ok: best ? met(best) : false, live, goal: best ? best.goal : null })
    }
    return out
  }

  // ───────────────────────── ring (canvas) ─────────────────────────
  let ringCv = null, ringSize = 0
  let shownP = 0 // what the ring currently shows (tweened toward the real value)
  function ringModel(now) {
    const a = active()
    if (a) {
      const el = now - a.start, p = el / (a.goal * H)
      return { mode: 'fast', p, goal: a.goal, el }
    }
    const last = done()[0]
    if (last && last.goal < 24) {
      const win = (24 - last.goal) * H, el = now - last.end
      if (el < win * 1.5) return { mode: 'eat', p: el / win, goal: last.goal, el }
    }
    return { mode: 'idle', p: 0, goal: goalOfPrefs(), el: 0 }
  }
  function drawRing(p) {
    const cv = ringCv; if (!cv || !cv.isConnected) return
    const S = ringSize, dpr = cv.width / S
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, S, S)
    const m = ringModel(Date.now())
    const cx = S / 2, cy = S / 2, lw = Math.max(9, S * 0.075), r = S / 2 - lw / 2 - S * 0.045
    const A0 = -Math.PI / 2
    const track = dark ? 'rgba(255,255,255,.085)' : 'rgba(255,255,255,.72)'
    // hour dots just inside the track; quarter marks a little bigger
    const hours = m.mode === 'eat' ? 24 - m.goal : m.goal
    const stepH = hours <= 24 ? 1 : hours <= 48 ? 2 : 4
    const rd = r - lw / 2 - S * 0.04
    for (let h = 0; h < hours; h += stepH) {
      const a = A0 + (h / hours) * Math.PI * 2, q = Math.abs((h / hours) * 4 - Math.round((h / hours) * 4)) < 1e-6
      g.beginPath(); g.arc(cx + Math.cos(a) * rd, cy + Math.sin(a) * rd, q ? 2.2 : 1.3, 0, Math.PI * 2)
      g.fillStyle = q ? mix(V['--mu'] || '#888', V['--bg'] || '#fff', 0.2) : mix(V['--mu'] || '#888', V['--bg'] || '#fff', 0.55)
      g.fill()
    }
    // track
    g.strokeStyle = track; g.lineWidth = lw
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke()
    const pp = Math.max(0, Math.min(1, p))
    let grad
    if (m.mode === 'eat') {
      const s = V['--sun'] || '#e08a12'
      grad = s
      try { if (g.createConicGradient) { const cg = g.createConicGradient(A0, cx, cy); cg.addColorStop(0, mix(s, '#ffffff', 0.45)); cg.addColorStop(1, s); grad = cg } } catch {}
    } else {
      const rg = ring()
      grad = rg[1]
      try {
        if (g.createConicGradient) { const cg = g.createConicGradient(A0, cx, cy); rg.forEach((c, i) => cg.addColorStop(i / (rg.length - 1) * 0.985, c)); cg.addColorStop(1, rg[rg.length - 1]); grad = cg }
        else { const lg = g.createLinearGradient(cx, cy - r, cx, cy + r); rg.forEach((c, i) => lg.addColorStop(i / (rg.length - 1), c)); grad = lg }
      } catch {}
    }
    if (pp > 0.002) {
      g.save()
      if (!dark) { g.shadowColor = 'rgba(80,40,200,.18)'; g.shadowBlur = 10 }
      g.strokeStyle = grad; g.lineWidth = lw; g.lineCap = 'round'
      g.beginPath(); g.arc(cx, cy, r, A0, A0 + pp * Math.PI * 2 * (pp >= 1 ? 1 : 0.9999)); g.stroke()
      g.restore()
      // the round start cap takes the gradient's first colour, not the wrapped-around last one
      if (pp < 1) { g.beginPath(); g.arc(cx, cy - r, lw / 2, Math.PI / 2, Math.PI * 1.5); g.fillStyle = m.mode === 'eat' ? mix(V['--sun'] || '#e08a12', '#ffffff', 0.45) : ring()[0]; g.fill() }
    }
    // overtime lap: a thin outer arc in sunrise amber
    if (m.mode === 'fast' && p > 1) {
      const op = Math.min(1, p - 1), ro = r + lw / 2 + S * 0.022
      g.strokeStyle = ring()[3]; g.lineWidth = Math.max(3, lw * 0.32); g.lineCap = 'round'
      g.beginPath(); g.arc(cx, cy, ro, A0, A0 + Math.max(0.02, op) * Math.PI * 2); g.stroke()
    }
    // milestones on the track
    if (m.mode !== 'eat') {
      const elH = m.mode === 'fast' ? (p * m.goal) : -1
      for (const ms of MILES) {
        if (ms.h <= 0 || ms.h >= m.goal) continue
        const a = A0 + (ms.h / m.goal) * Math.PI * 2, x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r
        const reached = elH >= ms.h && pp >= ms.h / m.goal
        g.beginPath(); g.arc(x, y, lw * 0.26, 0, Math.PI * 2)
        g.fillStyle = reached ? 'rgba(255,255,255,.95)' : mix(V['--mu'] || '#888', V['--bg'] || '#fff', 0.35)
        g.fill()
      }
    }
    // the tip: a glowing sun / moon dot
    if (m.mode !== 'idle' && pp > 0.002) {
      const a = A0 + pp * Math.PI * 2, x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r
      const tipC = m.mode === 'eat' ? (V['--sun'] || '#e08a12') : ringAt(pp)
      g.save(); g.shadowColor = tipC; g.shadowBlur = lw * 1.2
      g.beginPath(); g.arc(x, y, lw * 0.62, 0, Math.PI * 2); g.fillStyle = '#ffffff'; g.fill()
      g.restore()
      g.beginPath(); g.arc(x, y, lw * 0.34, 0, Math.PI * 2); g.fillStyle = tipC; g.fill()
    }
  }
  let tweening = false
  function setRing(target, animate) {
    if (!animate || reduced || Math.abs(target - shownP) < 0.004) { shownP = target; drawRing(shownP); return }
    const from = shownP, t0 = performance.now(), dur = 1100
    tweening = true
    for (const t of [...fx]) if (t.ring) fx.delete(t)
    fx.add({
      ring: true,
      step(now) { const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3); shownP = from + (target - from) * e; drawRing(shownP); return k < 1 },
      end() { tweening = false; shownP = ringModel(Date.now()).p; drawRing(shownP) }
    })
    kick()
    // if frames never come (hidden, headless), land on the real value anyway
    setTimeout(() => { if (tweening && !raf) { tweening = false; shownP = ringModel(Date.now()).p; drawRing(shownP) } }, dur + 200)
  }

  // ───────────────────────── render ─────────────────────────
  function sky(m) {
    // Night → dawn. The sky lightens and a sunrise glow grows as the fast nears its goal.
    const t = m.mode === 'fast' ? Math.max(0, Math.min(1, m.p)) : m.mode === 'eat' ? 1 : 0
    let s0, s1, glow, glowA, starA
    if (dark) {
      s0 = mix('#140f33', '#2a1640', t); s1 = mix('#1d1745', '#4a2236', t)
      glow = mix('#6a4cff', '#ff9a4a', t); glowA = m.mode === 'eat' ? 0.55 : 0.18 + t * 0.5; starA = m.mode === 'eat' ? 0.15 : 0.85 - t * 0.6
    } else {
      s0 = mix('#ece8ff', '#fff1f4', t); s1 = mix('#ddd6ff', '#ffe2c4', t)
      glow = mix('#b8a8ff', '#ffc178', t); glowA = m.mode === 'eat' ? 0.7 : 0.25 + t * 0.55; starA = 0
    }
    if (m.mode === 'eat') { s0 = dark ? '#2a1d1a' : '#fff6e6'; s1 = dark ? '#3a2614' : '#ffe6bd'; glow = dark ? '#ffb347' : '#ffcf7a' }
    return `--sky0:${s0};--sky1:${s1};--glow:${glow};--glowA:${glowA.toFixed(2)};--starA:${starA.toFixed(2)};--hl:${m.mode === 'eat' ? 'var(--sun)' : 'var(--ac)'}`
  }
  function heroHTML(now) {
    const a = active(), m = ringModel(now), compact = app.classList.contains('compact')
    const W = scroller.clientWidth - 32
    ringSize = compact ? Math.round(Math.min(150, Math.max(110, (app.clientHeight - 130)))) : Math.round(Math.max(220, Math.min(300, W - 34)))
    const goal = a ? a.goal : goalOfPrefs()
    const pl = a ? planLabel(a.plan, a.goal) : planLabel(prefs.plan, prefs.custom)
    let ctr = '', times = '', stage = '', acts = '', side = ''
    if (m.mode === 'fast') {
      const elH = m.el / H, s = stageAt(elH), nx = nextStage(elH), over = m.el >= a.goal * H
      ctr = `<div class="lb">${ic(I.moon)}Fasting</div><div class="big" data-live="el">${clock(m.el)}</div>
<div class="s1" data-live="left">${over ? `Goal reached · +${hm(m.el - a.goal * H)}` : `${hm(a.goal * H - m.el)} to go`}</div>
<div class="pct${over ? ' ok' : ''}" data-live="pct">${over ? '✓ ' : ''}${Math.floor(m.p * 100)}% of ${a.goal}h</div>`
      times = `<div class="times"><button class="tc edit" data-act="edit-start" aria-label="Edit start time"><small>${ic(I.pen)}Started</small><b>${esc(fmtTime.format(a.start))}</b><i>${esc(dayWord(a.start, now))}</i></button>
<div class="tc"><small>${ic(I.flame)}Goal</small><b>${esc(fmtTime.format(a.start + a.goal * H))}</b><i>${esc(dayWord(a.start + a.goal * H, now))} · ${esc(pl)}</i></div></div>`
      stage = `<div class="stage"><span class="sd">${ic(over ? I.check : I.flame)}</span><div class="sx"><b data-live="stage">${esc(s.t)}</b><span data-live="next">${nx ? `Next: ${esc(nx.t)} in ${hm(a.start + nx.h * H - now)}` : esc(s.d)}</span></div></div>`
      acts = `<div class="acts"><button class="cta end" data-act="end">End fast</button></div>`
      side = `<div class="side"><b>${esc(pl)} fast</b><span data-live="left2">${over ? 'Goal reached' : `${hm(a.goal * H - m.el)} to go`}</span></div>`
    } else {
      const last = done()[0]
      if (m.mode === 'eat') {
        const nextAt = last.end + (24 - last.goal) * H
        ctr = `<div class="lb">${ic(I.sun)}Eating window</div><div class="big sm" data-live="el">${clock(m.el)}</div>
<div class="s1">since your last fast</div><div class="pct" data-live="pct">${now < nextAt ? `Next fast ${esc(fmtTime.format(nextAt))}` : 'Ready for the next one'}</div>`
      } else {
        ctr = `<div class="lb">${ic(I.moon)}Ready</div><div class="big">${esc(pl)}</div>
<div class="s1">Fast ${goal} hours${goal < 24 ? `, eat in ${24 - goal}` : ''}</div>`
      }
      times = last ? `<div class="times"><div class="tc"><small>${ic(I.clock)}Last fast</small><b>${esc(hm(last.end - last.start))}</b><i>${met(last) ? 'Goal hit ✓' : `Goal was ${last.goal}h`}</i></div>
<div class="tc"><small>${ic(I.sun)}Ended</small><b>${esc(fmtTime.format(last.end))}</b><i>${esc(dayWord(last.end, now))}</i></div></div>` : ''
      acts = `<div class="acts"><button class="cta" data-act="start">${ic(I.moon)}Start ${esc(pl)} fast</button><button class="ghost" data-act="start-at" aria-label="Started earlier">${ic(I.clock)}Earlier</button></div>`
      side = `<div class="side"><b>${m.mode === 'eat' ? 'Eating window' : `Ready for ${esc(pl)}`}</b><span>${last ? `Last fast ${esc(hm(last.end - last.start))}` : `Fast ${goal} hours`}</span></div>`
    }
    return `<div class="hero" style="${sky(m)}"><div class="stars"></div>
<div class="ringw" style="width:${ringSize}px;height:${ringSize}px"><canvas class="ring" width="${Math.round(ringSize * DPR())}" height="${Math.round(ringSize * DPR())}" style="width:${ringSize}px;height:${ringSize}px" aria-hidden="true"></canvas><div class="ctr">${ctr}</div></div>
${side}${times}${stage}${acts}</div>`
  }
  function statsHTML(now) {
    const d = done(), last7 = d.filter((f) => f.end >= addDays(midnight(now), -6))
    const avg = last7.length ? last7.reduce((s, f) => s + (f.end - f.start), 0) / last7.length : 0
    const longest = d.reduce((m, f) => Math.max(m, f.end - f.start), 0)
    const sk = streak(now)
    return `<div class="stats">
<div class="st"><small>Streak</small><b>${nf.format(sk)}<u>${sk === 1 ? 'day' : 'days'}</u></b><i>in a row</i></div>
<div class="st" style="animation-delay:.05s"><small>7-day avg</small><b>${avg ? nf1.format(avg / H) : '–'}<u>${avg ? 'h' : ''}</u></b><i>${nf.format(last7.length)} ${last7.length === 1 ? 'fast' : 'fasts'}</i></div>
<div class="st" style="animation-delay:.1s"><small>Longest</small><b>${longest ? nf1.format(longest / H) : '–'}<u>${longest ? 'h' : ''}</u></b><i>${nf.format(d.length)} total</i></div></div>`
  }
  function chartHTML(now) {
    const wk = week(now), goal = active()?.goal || goalOfPrefs()
    const maxV = Math.max(goal * 1.3, ...wk.map((w) => Math.max(w.h, w.live))) || 1
    const Wd = 330, Hc = 150, top = 18, bot = 22, ch = Hc - top - bot, bw = 26, gap = (Wd - bw * 7) / 7
    const y = (v) => top + ch - (v / maxV) * ch
    const rg = ring()
    let bars = ''
    wk.forEach((w, i) => {
      const x = gap / 2 + i * (bw + gap)
      const v = Math.max(w.h, w.live), isLive = w.live > w.h
      if (v > 0) {
        const h = Math.max(6, ch - (y(v) - top))
        const fill = isLive ? 'url(#fs-hatch)' : w.ok ? 'url(#fs-bar)' : 'url(#fs-bar-dim)'
        bars += `<rect x="${x}" y="${top + ch - h}" width="${bw}" height="${h}" rx="9" fill="${fill}" style="animation:fs-in .5s ${0.04 * i}s both"/>`
        bars += `<text x="${x + bw / 2}" y="${top + ch - h - 5}" text-anchor="middle" font-size="11" font-weight="750" fill="${isLive ? 'var(--ac)' : 'var(--mu)'}" stroke="var(--sf)" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${nf1.format(v)}</text>`
      } else {
        bars += `<rect x="${x}" y="${top + ch - 6}" width="${bw}" height="6" rx="3" fill="var(--track)"/>`
      }
      const today = i === 6
      bars += `<text x="${x + bw / 2}" y="${Hc - 5}" text-anchor="middle" font-size="12" font-weight="${today ? 850 : 650}" fill="${today ? 'var(--tx)' : 'var(--mu)'}">${esc(today ? 'Today' : fmtNarrow.format(w.d0))}</text>`
    })
    const gy = y(goal)
    if (!wk.some((w) => w.h || w.live)) bars += `<text x="${Wd / 2}" y="${top + ch / 2 + 22}" text-anchor="middle" font-size="13.5" font-weight="650" fill="var(--mu)">No fasts this week yet</text>`
    return `<div class="sec chart"><div class="sh"><h2>This week</h2><span>goal ${goal}h</span></div><div class="card">
<svg viewBox="0 0 ${Wd} ${Hc}" role="img" aria-label="Hours fasted in the last 7 days">
<defs><linearGradient id="fs-bar" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${rg[0]}"/><stop offset=".6" stop-color="${rg[2]}"/><stop offset="1" stop-color="${rg[3]}"/></linearGradient>
<linearGradient id="fs-bar-dim" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${rg[0]}" stop-opacity=".38"/><stop offset="1" stop-color="${rg[1]}" stop-opacity=".38"/></linearGradient>
<pattern id="fs-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="${rg[0]}" fill-opacity=".22"/><rect width="3.2" height="7" fill="${rg[1]}" fill-opacity=".7"/></pattern></defs>
<line x1="0" x2="${Wd}" y1="${gy}" y2="${gy}" stroke="var(--ac)" stroke-width="1.5" stroke-dasharray="4 5" opacity=".7"/>
${bars}</svg>
<div class="legend"><span><i style="background:linear-gradient(${rg[0]},${rg[3]})"></i>Goal hit</span><span><i style="background:${rg[0]};opacity:.4"></i>Short</span><span><i style="background:repeating-linear-gradient(45deg,${rg[1]} 0 3px,transparent 3px 6px)"></i>In progress</span></div></div></div>`
  }
  function milesHTML(now) {
    const a = active(), goal = a ? a.goal : goalOfPrefs()
    const elH = a ? (now - a.start) / H : -1
    const list = MILES.filter((m) => m.h <= goal)
    const after = MILES.find((m) => m.h > goal)
    if (after) list.push(after)
    const curIdx = a ? list.reduce((k, m, i) => (elH >= m.h ? i : k), 0) : -1
    const rows = list.map((m, i) => {
      const doneM = a && elH >= m.h, isGoal = m.h === goal, t = goal ? Math.min(1, m.h / Math.max(goal, 1)) : 0
      const mc = ringAt(t), mc2 = ringAt(Math.min(1, (list[i + 1]?.h ?? m.h) / goal))
      const tag = i === curIdx ? '<em>Now</em>' : isGoal ? '<em style="--mc:var(--ac)">Goal</em>' : ''
      const eta = !a ? '' : !doneM ? `in ${hm(a.start + m.h * H - now)}` : `${m.h}h`
      return `<div class="ml${doneM ? ' done' : ''}${i === curIdx ? ' now' : ''}${isGoal ? ' goal' : ''}" style="--mc:${mc};--mc2:${mc2};animation-delay:${0.03 * i}s"><div class="dot">${doneM ? ic(I.check) : m.h + 'h'}</div><div class="mx"><b>${esc(m.t)}${tag}</b><span>${esc(m.d)}</span></div><div class="mh">${esc(eta)}</div></div>`
    }).join('')
    return `<div class="sec"><div class="sh"><h2>Milestones</h2><span>${a ? `${nf1.format(Math.max(0, elH))}h in` : `for a ${goal}h fast`}</span></div><div class="card"><div class="miles">${rows}</div></div>
<p class="note">Milestone times are typical estimates, not medical advice.</p></div>`
  }
  function mini(f) {
    const p = Math.min(1, (f.end - f.start) / (f.goal * H)), r = 16, c = 2 * Math.PI * r, ok = met(f), rg = ring()
    return `<svg class="mini" viewBox="0 0 40 40"><circle cx="20" cy="20" r="${r}" fill="none" stroke="var(--track)" stroke-width="5"/>
<circle cx="20" cy="20" r="${r}" fill="none" stroke="${ok ? rg[2] : rg[0]}" stroke-opacity="${ok ? 1 : 0.55}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${(c * p).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 20 20)"/>
${ok ? `<path d="M14.5 20.5l3.6 3.6 7.4-7.6" fill="none" stroke="${rg[2]}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>` : `<text x="20" y="24" text-anchor="middle" font-size="11" font-weight="800" fill="var(--mu)">${Math.round(p * 100)}</text>`}</svg>`
  }
  function histHTML(now) {
    const d = done()
    if (!d.length) {
      return `<div class="sec"><div class="sh"><h2>History</h2><button class="addp" data-act="log">${ic(I.plus)}Log past</button></div><div class="card"><div class="empty">
<b>Your fasts will show up here</b><p>Start one above, or see how it looks with a week of examples.</p><button class="tryex" data-act="try">Try an example</button></div></div></div>`
    }
    const list = showAll ? d.slice(0, 60) : d.slice(0, 5)
    const rows = list.map((f, i) => `<button class="row" data-edit="${esc(f.id)}" style="animation-delay:${0.03 * i}s">${mini(f)}<div class="rx"><b>${esc(hm(f.end - f.start))}${f.sample ? '<em class="tag ex">Example</em>' : `<em class="tag">${esc(planLabel(f.plan, f.goal))}</em>`}</b><span>${esc(dayWord(f.end, now))} · ${esc(shortT(f.start))} – ${esc(shortT(f.end))}</span></div>${ic(I.pen, 'rp')}</button>`).join('')
    const more = d.length > 5 ? `<button class="more${showAll ? ' open' : ''}" data-act="all">${showAll ? 'Show less' : `Show all ${nf.format(d.length)}`}${ic(I.chev)}</button>` : ''
    return `<div class="sec"><div class="sh"><h2>History</h2><button class="addp" data-act="log">${ic(I.plus)}Log past</button></div><div class="card" style="padding:6px 8px"><div class="hist">${rows}</div>${more}</div></div>`
  }
  function renderAll(first) {
    if (!loaded) return
    const now = Date.now(), a = active(), top = scroller.scrollTop
    const banner = hasSamples() ? `<div class="banner"><p><b>Example data.</b> Play with it, then clear it to start fresh.</p><button class="clr" data-act="clear-ex">Clear</button></div>` : ''
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(now))}</div><h1>${a ? 'Fasting' : 'Fasting Timer'}</h1></div>
<button class="plan" data-act="plan" aria-label="Choose a plan">${esc(a ? planLabel(a.plan, a.goal) : planLabel(prefs.plan, prefs.custom))}${ic(I.chev)}</button></div>
${heroHTML(now)}${banner}${statsHTML(now)}${chartHTML(now)}${milesHTML(now)}${histHTML(now)}`
    app.classList.toggle('calm', !first)
    scroller.scrollTop = first ? 0 : top
    ringCv = scroller.querySelector('canvas.ring')
    const target = ringModel(now).p
    if (first) shownP = 0
    setRing(target, first || Math.abs(target - shownP) > 0.02)
    checkGoal(now)
  }

  // ───────────────────────── live tick (derived from the stored start timestamp) ─────────────────────────
  let tickT = 0, lastStageT = ''
  function tick() {
    if (!loaded || ctx.paused) return
    const now = Date.now(), a = active(), m = ringModel(now)
    const q = (k) => scroller.querySelector(`[data-live="${k}"]`)
    const el = q('el'); if (el) el.textContent = clock(m.el)
    if (m.mode === 'fast' && a) {
      const over = m.el >= a.goal * H
      const left = q('left'); if (left) left.textContent = over ? `Goal reached · +${hm(m.el - a.goal * H)}` : `${hm(a.goal * H - m.el)} to go`
      const left2 = q('left2'); if (left2) left2.textContent = over ? 'Goal reached' : `${hm(a.goal * H - m.el)} to go`
      const pct = q('pct'); if (pct) { pct.textContent = `${over ? '✓ ' : ''}${Math.floor(m.p * 100)}% of ${a.goal}h`; pct.classList.toggle('ok', over) }
      const s = stageAt(m.el / H), nx = nextStage(m.el / H)
      const nxEl = q('next'); if (nxEl) nxEl.textContent = nx ? `Next: ${nx.t} in ${hm(a.start + nx.h * H - now)}` : s.d
      if (lastStageT && lastStageT !== s.t) { lastStageT = s.t; renderAll(false); return }
      lastStageT = s.t
    } else if (m.mode === 'eat') {
      if (m.p >= 1.5) { renderAll(false); return }
      const last = done()[0], pct = q('pct')
      if (pct && last && now >= last.end + (24 - last.goal) * H) pct.textContent = 'Ready for the next one'
    }
    if (!tweening) { shownP = m.p; drawRing(shownP) }
    checkGoal(now)
  }
  function checkGoal(now) {
    const a = active()
    if (!a || party[a.id] || now - a.start < a.goal * H) return
    party[a.id] = 1
    const keys = Object.keys(party); if (keys.length > 30) for (const k of keys.slice(0, keys.length - 30)) delete party[k]
    save({ party })
    const r = ringCv?.getBoundingClientRect(), b = app.getBoundingClientRect()
    setTimeout(() => confetti(r ? r.left - b.left + r.width / 2 : b.width / 2, r ? r.top - b.top + r.height / 2 : 200), 350)
    toast(`Goal reached — ${a.goal} hours!`)
  }
  function startTick() { clearInterval(tickT); tickT = setInterval(tick, 1000) }
  cleanups.push(() => clearInterval(tickT))
  cleanups.push(ctx.onPause?.(() => { clearInterval(tickT); stopFx() }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { if (!loaded) return; renderAll(false); startTick() }) || (() => {}))
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); if (loaded) renderAll(false) }) || (() => {}))

  // ───────────────────────── actions ─────────────────────────
  function startFast(at) {
    if (active()) return
    const goal = goalOfPrefs()
    const f = { id: uid(), start: at ?? Date.now(), end: null, goal, plan: PLAN[prefs.plan] ? prefs.plan : `${goal}h`, sample: false }
    fasts.set(f.id, f); put(f)
    lastStageT = ''
    shownP = 0
    renderAll(false)
    toast(at && Date.now() - at > 6e4 ? `Fast started ${hm(Date.now() - at)} ago` : `${planLabel(f.plan, f.goal)} fast started — good luck!`)
  }
  function endFast() {
    const a = active(); if (!a) return
    const now = Date.now()
    if (now - a.start < 6e4) {
      fasts.delete(a.id); del(a.id); renderAll(false)
      toast('Fast cancelled', () => { fasts.set(a.id, a); put(a); renderAll(false) })
      return
    }
    const f = { ...a, end: now }
    fasts.set(f.id, f); put(f)
    renderAll(false)
    toast(`Saved · ${hm(f.end - f.start)}${met(f) ? ' — goal hit' : ''}`, () => { fasts.set(a.id, a); put(a); renderAll(false) })
  }
  scroller.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return
    const act = b.dataset.act
    if (b.dataset.edit) { openSheet('entry', b.dataset.edit); return }
    if (act === 'retry') { skeleton(); load(); return }
    if (act === 'start') { startFast(); return }
    if (act === 'start-at') { openSheet('start'); return }
    if (act === 'edit-start') { openSheet('start'); return }
    if (act === 'end') { endFast(); return }
    if (act === 'plan') { openSheet('plan'); return }
    if (act === 'log') { openSheet('entry'); return }
    if (act === 'all') { showAll = !showAll; save({ all: showAll }); renderAll(false); return }
    if (act === 'try') { seedExamples(); shownP = 0; renderAll(true); return }
    if (act === 'clear-ex') {
      const gone = [...fasts.values()].filter((f) => f.sample)
      for (const f of gone) { fasts.delete(f.id); del(f.id) }
      shownP = 0
      renderAll(true)
      toast(`Cleared ${gone.length} example${gone.length === 1 ? '' : 's'}`, () => { for (const f of gone) { fasts.set(f.id, f); put(f) } renderAll(true) })
    }
  })

  // ───────────────────────── sheet (start time / plan / entry) ─────────────────────────
  let mode = null, draft = null, closeT = 0
  function openSheet(m, id) {
    mode = m
    const now = Date.now(), a = active()
    if (m === 'start') draft = { start: a ? a.start : now - 30 * 6e4 }
    if (m === 'plan') draft = { plan: a ? (PLAN[a.plan] ? a.plan : 'custom') : prefs.plan, custom: a && !PLAN[a.plan] ? a.goal : prefs.custom }
    if (m === 'entry') {
      const f = id ? fasts.get(id) : null
      if (id && !f) return
      draft = f ? { id: f.id, start: f.start, end: f.end, goal: f.goal } : { id: null, start: addDays(midnight(now), -1) + 20 * H, end: midnight(now) + 12 * H > now ? now : midnight(now) + 12 * H, goal: goalOfPrefs() }
    }
    paintSheet()
    clearTimeout(closeT)
    toastEl.classList.remove('on') // never cover the sheet's buttons
    layer.classList.add('show')
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
    setTimeout(() => layer.classList.add('open'), 40)
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    try { document.activeElement?.blur?.() } catch {}
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; draft = null; mode = null }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  function paintPrev() {
    const pv = sbody.querySelector('.prev'); if (!pv || !draft) return
    const now = Date.now(), errEl = sbody.querySelector('.serr'), sv = sbody.querySelector('.save')
    let ok = true, big = '', small = ''
    if (mode === 'start') {
      const el = now - draft.start
      ok = isFinite(draft.start) && el >= 0 && el < 7 * 24 * H
      small = active() ? 'You’ve been fasting for' : el < 6e4 ? 'Your fast starts' : 'Your fast began'
      big = !ok ? (el < 0 ? 'That’s in the future' : 'Pick a time') : active() ? hm(el) : el < 6e4 ? 'Right now' : `${hm(el)} ago`
    } else {
      const d = draft.end - draft.start
      ok = isFinite(d) && d > 0 && d < 7 * 24 * H && draft.end <= now + 6e4
      small = ok ? `${Math.round(d / (draft.goal * H) * 100)}% of a ${draft.goal}h goal` : 'Duration'
      big = ok ? hm(d) : !isFinite(d) ? 'Pick both times' : d <= 0 ? 'Ends before it starts' : draft.end > now + 6e4 ? 'Ends in the future' : 'Too long'
    }
    pv.classList.toggle('bad', !ok)
    pv.querySelector('small').textContent = small
    pv.querySelector('b').textContent = big
    if (sv) sv.disabled = !ok
    if (errEl) errEl.textContent = ''
  }
  function paintSheet() {
    if (!draft) return
    const now = Date.now(), a = active()
    if (mode === 'start') {
      const qd = [['Now', 0], ['15 min ago', 15], ['30 min ago', 30], ['1 h ago', 60], ['2 h ago', 120], ['3 h ago', 180]]
      sbody.innerHTML = `<div class="shd"><b>${a ? 'When did you start?' : 'Started earlier?'}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="prev">${ic(I.moon)}<div><small></small><b></b></div></div>
<label class="lbl" for="fs-st">Start time</label>
<input id="fs-st" class="fld" type="datetime-local" data-f="start" value="${toInput(draft.start)}" max="${toInput(now)}">
<div class="qds">${qd.map(([l, m]) => `<button class="qd" data-ago="${m}">${l}</button>`).join('')}</div>
<div class="serr"></div>
<div class="sact">${a ? `<button class="del" data-s="cancel">${ic(I.trash)}Cancel fast</button>` : ''}<button class="save" data-s="save">${a ? 'Save' : 'Start fast'}</button></div>`
    } else if (mode === 'plan') {
      const isC = draft.plan === 'custom'
      sbody.innerHTML = `<div class="shd"><b>Choose your plan</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
${a ? '<p style="margin:0 2px 10px;color:var(--mu);font-size:13.5px;font-weight:550">Changes the goal of the fast you’re on.</p>' : ''}
<div class="pcs">${PLANS.map((p) => `<button class="pc${p.k === draft.plan ? ' on' : ''}" data-plan="${p.k}"><b>${p.k}</b><strong>${p.n}</strong><span>${p.d}</span></button>`).join('')}
<button class="pc${isC ? ' on' : ''}" data-plan="custom"><b>Custom</b><strong>Your length</strong><span>Any length, 1–72 hours</span></button></div>
<div class="custom${isC ? ' on' : ''}"><button class="step" data-step="-1" aria-label="One hour less">${ic(I.minus)}</button><div class="cx" style="text-align:center"><b data-cv>${draft.custom}h</b><span>custom fast${draft.custom < 24 ? ` · ${24 - draft.custom}h to eat` : ''}</span></div><button class="step" data-step="1" aria-label="One hour more">${ic(I.plus)}</button></div>
<div class="sact"><button class="save" data-s="save">Use ${isC ? `${draft.custom}h` : esc(draft.plan)}</button></div>`
    } else {
      const f = draft.id ? fasts.get(draft.id) : null
      sbody.innerHTML = `<div class="shd"><b>${f ? 'Edit fast' : 'Log a past fast'}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="prev">${ic(I.clock)}<div><small></small><b></b></div></div>
<label class="lbl" for="fs-a">Started</label>
<input id="fs-a" class="fld" type="datetime-local" data-f="start" value="${toInput(draft.start)}" max="${toInput(now)}">
<label class="lbl" for="fs-b">Ended</label>
<input id="fs-b" class="fld" type="datetime-local" data-f="end" value="${toInput(draft.end)}" max="${toInput(now)}">
<span class="lbl">Goal</span>
<div class="qds">${[12, 14, 16, 18, 20, 23, 36].map((h) => `<button class="qd${h === draft.goal ? ' on' : ''}" data-goal="${h}">${h}h</button>`).join('')}</div>
<div class="serr"></div>
<div class="sact">${f ? `<button class="del" data-s="delete">${ic(I.trash)}Delete</button>` : ''}<button class="save" data-s="save">${f ? 'Save' : 'Add to history'}</button></div>`
    }
    sbody.scrollTop = 0
    paintPrev()
  }
  sbody.addEventListener('input', (e) => {
    const f = e.target.dataset?.f; if (!f || !draft) return
    const v = fromInput(e.target.value)
    if (f === 'start') draft.start = v
    if (f === 'end') draft.end = v
    sbody.querySelectorAll('[data-ago].on').forEach((q) => q.classList.remove('on'))
    paintPrev()
  })
  sbody.addEventListener('click', (e) => {
    if (!draft) return
    const b = e.target.closest('button'); if (!b) return
    if (b.dataset.ago != null) {
      draft.start = Date.now() - Number(b.dataset.ago) * 6e4
      const i = sbody.querySelector('[data-f=start]'); if (i) i.value = toInput(draft.start)
      sbody.querySelectorAll('[data-ago]').forEach((q) => q.classList.toggle('on', q === b))
      paintPrev(); return
    }
    if (b.dataset.plan) { draft.plan = b.dataset.plan; const top = sbody.scrollTop; paintSheet(); sbody.scrollTop = top; return }
    if (b.dataset.step) { draft.custom = Math.max(1, Math.min(72, draft.custom + Number(b.dataset.step))); draft.plan = 'custom'; const top = sbody.scrollTop; paintSheet(); sbody.scrollTop = top; return }
    if (b.dataset.goal) { draft.goal = Number(b.dataset.goal); const top = sbody.scrollTop; const s = draft.start, en = draft.end; paintSheet(); draft.start = s; draft.end = en; sbody.scrollTop = top; return }
    const s = b.dataset.s
    if (s === 'close') { closeSheet(); return }
    if (mode === 'start') {
      const a = active()
      if (s === 'cancel' && a) {
        fasts.delete(a.id); del(a.id); closeSheet(); renderAll(false)
        toast('Fast cancelled', () => { fasts.set(a.id, a); put(a); renderAll(false) })
        return
      }
      if (s === 'save') {
        const el = Date.now() - draft.start
        if (!isFinite(draft.start) || el < 0) { sbody.querySelector('.serr').textContent = 'Pick a time that’s already passed.'; return }
        if (a) { const f = { ...a, start: draft.start }; fasts.set(f.id, f); put(f); closeSheet(); renderAll(false); toast(`Start moved to ${when(f.start, Date.now())}`) }
        else { const at = draft.start; closeSheet(); setTimeout(() => startFast(at), 120) }
      }
      return
    }
    if (mode === 'plan' && s === 'save') {
      prefs = { plan: draft.plan, custom: draft.custom }
      putPrefs()
      const a = active(), goal = goalOfPrefs()
      if (a) { const f = { ...a, goal, plan: PLAN[prefs.plan] ? prefs.plan : `${goal}h` }; fasts.set(f.id, f); put(f) }
      closeSheet(); renderAll(false)
      return
    }
    if (mode === 'entry') {
      const old = draft.id ? fasts.get(draft.id) : null
      if (s === 'delete' && old) {
        fasts.delete(old.id); del(old.id); closeSheet(); renderAll(false)
        toast('Fast deleted', () => { fasts.set(old.id, old); put(old); renderAll(false) })
        return
      }
      if (s === 'save') {
        const f = sanitize({ id: old ? old.id : uid(), start: draft.start, end: draft.end, goal: draft.goal, plan: old && old.goal === draft.goal ? old.plan : (PLANS.find((p) => p.h === draft.goal)?.k || `${draft.goal}h`), sample: false })
        if (!f || f.end > Date.now() + 6e4) { sbody.querySelector('.serr').textContent = 'Check the start and end times.'; return }
        fasts.set(f.id, f); put(f); closeSheet(); renderAll(false)
        toast(old ? 'Fast updated' : `Added · ${hm(f.end - f.start)}`)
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
