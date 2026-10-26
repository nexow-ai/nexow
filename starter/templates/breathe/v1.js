// nexow:mobile-ready
// Breathe — guided breathing on a phone. Pick a rhythm (Box 4-4-4-4, 4-7-8, Coherent 5-5 or
// your own counts), a length, and follow the orb: it fills as you breathe in, rests while you
// hold, empties as you breathe out, while a light travels the track one lap per breath (a
// square for box breathing, a ring for the others). Every finished session is counted: today,
// day streak, minutes this week, a 7-day strip and a history you can prune.
//
// STORAGE (ctx.store — one key per session so two devices never clobber each other)
//   s:<id>  -> { id, at (start ms), day 'YYYY-MM-DD', pat (pattern key), name, rhythm '4-7-8',
//               secs (breathing seconds), breaths (full cycles), done (reached the end),
//               sample? (true on the first-run examples) }
//   custom  -> { in, h1, out, h2 }  your own counts in seconds
//   meta    -> { seeded: true }     examples are only ever added once
// ctx.state keeps UI prefs only: pat, len (minutes), snd (sound cues), vib (vibration).
// Timing never decrements a counter: a session keeps its start timestamp and the paused total,
// so the orb stays exact across pauses, frame drops and backgrounding (the host pausing the
// widget pauses the session). Nothing here touches the network.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('brw')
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
  let C = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#081a33', 0.55) : mix(bg0, '#e4f1fb', 0.7)
    C = dark
      ? { ac: '#62b6ff', aq: '#46dfe8', li: '#a99bff', rest: '#7d86b8', o1: '#8ff3f6', o2: '#3c7cf0', dot: '#ffffff' }
      : { ac: '#1670c2', aq: '#10aec4', li: '#7a68ee', rest: '#97a3c4', o1: '#86e6f0', o2: '#2a86dc', dot: '#ffffff' }
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', C.ac, 0.07),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.46),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#0b3260', 0.1),
      '--ac': C.ac, '--aq': C.aq, '--li': C.li, '--rest': C.rest, '--o1': C.o1, '--o2': C.o2,
      '--ac-soft': dark ? mix(bg, C.ac, 0.2) : mix('#ffffff', C.ac, 0.1),
      '--ac-ink': dark ? '#04172d' : '#ffffff',
      '--hero1': dark ? '#0f2647' : '#dcefff',
      '--hero2': dark ? '#16173f' : '#efeaff',
      '--run1': dark ? '#071428' : '#e8f4ff',
      '--run2': dark ? '#13123a' : '#f1edff',
      '--del': dark ? '#f87171' : '#dc2626',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(11,50,96,.05), 0 8px 24px rgba(11,50,96,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.58)' : 'rgba(6,24,48,.3)',
      '--toast': dark ? '#1b2a44' : '#0e2340'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }
  const phCol = (k) => k === 'in' ? C.aq : k === 'hold' ? C.li : k === 'out' ? C.ac : C.rest

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y || 2000, (m || 1) - 1, d || 1) }
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayD = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()) }
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtDay = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'short', day: 'numeric' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const clock = (s) => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${pad(s % 60)}` }
  const dur = (s) => s < 60 ? `${Math.round(s)} s` : `${nf.format(Math.round(s / 60))} min`
  const sec = (n) => (Math.round(n * 10) / 10).toString()
  const ease = (u) => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, u)))) / 2
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    snd: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
    mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    vib: '<rect x="8" y="3.5" width="8" height="17" rx="2.2"/><path d="M4.5 8v8M19.5 8v8"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
    pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="3"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    flame: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5.2 1.6 1 2.6 2 3 0-3 0-5.5 1-8.5z"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    minus: '<path d="M6 12h12"/>',
    plus: '<path d="M12 6v12M6 12h12"/>'
  }

  // ───────────────────────── patterns ─────────────────────────
  const LABEL = { in: 'Breathe in', hold: 'Hold', out: 'Breathe out', rest: 'Hold' }
  const SHORT = { in: 'In', hold: 'Hold', out: 'Out', rest: 'Hold' }
  const HINT = {
    in: 'Slowly, through your nose',
    hold: 'Lungs full · shoulders soft',
    out: 'Long and slow, let it all go',
    rest: 'Lungs empty · stay relaxed'
  }
  let custom = { in: 4, h1: 2, out: 6, h2: 0 }
  const BASE = [
    { k: 'box', name: 'Box breathing', short: 'Box', tag: 'Steady, clear focus', shape: 'box', ph: [['in', 4], ['hold', 4], ['out', 4], ['rest', 4]] },
    { k: '478', name: '4-7-8 Relax', short: 'Relax', tag: 'Wind down for sleep', shape: 'ring', ph: [['in', 4], ['hold', 7], ['out', 8]] },
    { k: 'coherent', name: 'Coherent', short: 'Coherent', tag: 'Six breaths a minute', shape: 'ring', ph: [['in', 5], ['out', 5]] },
    { k: 'custom', name: 'Your rhythm', short: 'Custom', tag: 'Your own counts', shape: 'ring', ph: [] }
  ]
  const clampC = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d }
  function sanitizeCustom(c) {
    return { in: clampC(c?.in, 2, 12, 4), h1: clampC(c?.h1, 0, 12, 2), out: clampC(c?.out, 2, 12, 6), h2: clampC(c?.h2, 0, 12, 0) }
  }
  function pattern(k) {
    const p = BASE.find((x) => x.k === k) || BASE[0]
    if (p.k !== 'custom') return p
    const c = custom
    return { ...p, ph: [['in', c.in], ['hold', c.h1], ['out', c.out], ['rest', c.h2]].filter((x) => x[1] > 0) }
  }
  const cycleOf = (p) => p.ph.reduce((a, x) => a + x[1], 0)
  const rhythmOf = (p) => p.ph.map((x) => x[1]).join('-')
  const LENS = [1, 3, 5, 10]
  const cyclesFor = (p, min) => Math.max(1, Math.round((min * 60) / cycleOf(p)))

  // prefs
  let patK = BASE.some((p) => p.k === ctx.state?.pat) ? ctx.state.pat : 'box'
  let lenM = LENS.includes(ctx.state?.len) ? ctx.state.len : 3
  let snd = ctx.state?.snd === true
  let vib = ctx.state?.vib !== false
  const canVib = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function'

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'br-app'
  app.innerHTML = `
<style>
#root.brw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.brw>#br-app{overflow:hidden!important;min-height:0}
#br-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#br-app *{box-sizing:border-box}
#root #br-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent}
#root #br-app svg{max-height:none!important}
#root #br-app :is(h1,h2,p,b,span,small,div){overflow-wrap:normal}
#br-app .ic{width:20px;height:20px;flex:none}
#br-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#root #br-app :is(.iconbtn,.begin,.pat,.len,.cta,.ghost,.pp,.end,.step,.rrow .del,.seeall,.clr,.save):active{transform:scale(.96)}
/* header */
#br-app .hd{display:flex;align-items:flex-end;gap:10px;padding:4px 2px 0}
#br-app .hd .t{flex:1;min-width:0}
#br-app .eyebrow{font-size:13px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#br-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.025em;white-space:nowrap}
#br-app .sub{margin-top:5px;color:var(--mu);font-size:14px;font-weight:560;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#br-app .sub .ic{width:15px;height:15px;color:#f59e0b;vertical-align:-2px;margin-right:3px}
#root #br-app .iconbtn{width:44px;height:44px;border-radius:22px;flex:none;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--mu);transition:color .2s,background .2s}
#root #br-app .iconbtn.on{color:var(--ac);background:var(--ac-soft)}
#br-app .hd .iconbtn{margin-bottom:2px}
/* hero */
#br-app .hero{position:relative;margin-top:16px;padding:14px 16px 16px;border-radius:28px;background:linear-gradient(165deg,var(--hero1),var(--hero2));border:var(--border);box-shadow:var(--shadow);overflow:hidden}
#br-app .hero::before{content:"";position:absolute;inset:-30% -20% auto;height:70%;background:radial-gradient(closest-side,color-mix(in srgb,var(--aq) 22%,transparent),transparent);pointer-events:none}
#br-app .hero .htop{position:relative;display:flex;align-items:center;gap:8px}
#br-app .hero .pn{flex:1;min-width:0;font-size:19px;font-weight:780;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#br-app .hero .cy{font-size:13px;font-weight:650;color:var(--mu);white-space:nowrap}
#br-app .stagebox{position:relative;width:min(232px,64vw);aspect-ratio:1;margin:8px auto 4px}
#root #br-app .stage{display:block;width:100%;height:100%;max-width:none!important;overflow:visible}
#br-app .legend{position:relative;display:flex;justify-content:center;gap:5px;flex-wrap:nowrap;margin-top:6px}
#br-app .legend span{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 9px;border-radius:14px;background:color-mix(in srgb,var(--sf) 70%,transparent);font-size:12.5px;font-weight:650;white-space:nowrap;min-width:0}
#br-app .legend i{width:8px;height:8px;border-radius:50%;background:var(--c);flex:none}
#br-app .lens{position:relative;display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:14px;padding:4px;border-radius:18px;background:color-mix(in srgb,var(--sf) 62%,transparent)}
#root #br-app .len{height:38px;border-radius:14px;font-size:14px;font-weight:700;color:var(--mu);transition:background .2s,color .2s}
#root #br-app .len.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#root #br-app .begin{position:relative;display:flex;align-items:center;justify-content:center;gap:10px;width:100%;height:56px;margin-top:12px;border-radius:20px;color:var(--ac-ink);font-size:17px;font-weight:780;
  background:linear-gradient(135deg,var(--aq),var(--ac));box-shadow:0 10px 24px color-mix(in srgb,var(--ac) 35%,transparent);transition:transform .15s}
#br-app .begin small{font-size:13px;font-weight:650;opacity:.85}
#br-app .begin .ic{width:18px;height:18px}
/* stage */
#br-app .stage .trk{fill:none;stroke-linecap:round;stroke-width:7;transition:opacity .4s}
#br-app .stage .base{fill:none;stroke:var(--hair);stroke-width:7}
#br-app .stage .glow{transition:none}
#br-app .idle .orbg{transform-box:fill-box;transform-origin:center;animation:br-idle var(--cyc,10s) ease-in-out infinite}
#br-app .idle .dotg{display:none}
#br-app .idle .trk{opacity:.85}
/* sections */
#br-app .sec{display:flex;align-items:baseline;gap:10px;margin:26px 4px 10px}
#br-app .sec h2{flex:1;margin:0;font-size:20px;font-weight:780;letter-spacing:-.01em;white-space:nowrap}
#br-app .sec small{font-size:13px;font-weight:650;color:var(--mu);white-space:nowrap}
#root #br-app .seeall{height:32px;padding:0 4px;color:var(--ac);font-weight:700;font-size:14px}
#br-app .pats{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#root #br-app .pat{position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-height:112px;padding:12px 12px 12px 14px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:left;white-space:normal;transition:box-shadow .2s,transform .15s}
#root #br-app .pat.on{box-shadow:0 0 0 2.5px var(--ac),var(--shadow)}
#br-app .pat .gl{width:34px;height:34px;margin-bottom:6px}
#br-app .pat b{font-size:16px;font-weight:760;white-space:nowrap}
#br-app .pat .r{font-size:13px;font-weight:700;color:var(--ac);letter-spacing:.02em}
#br-app .pat small{font-size:12.5px;color:var(--mu);font-weight:560;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
#br-app .pat .ed{position:absolute;right:10px;top:10px;width:30px;height:30px;border-radius:15px;display:grid;place-items:center;background:var(--sf2);color:var(--ac)}
#br-app .pat .ed .ic{width:15px;height:15px}
/* stats */
#br-app .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
#br-app .stat{padding:12px 12px 11px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0}
#br-app .stat b{display:block;font-size:28px;font-weight:800;letter-spacing:-.03em;line-height:1.05;font-family:"SF Pro Rounded",-apple-system,system-ui,sans-serif}
#br-app .stat small{display:block;margin-top:3px;font-size:12.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#br-app .stat.st b{color:#f08a0b}
#br-app .stat .u{margin-left:3px;font-size:14px;font-weight:700;letter-spacing:0;color:var(--mu)}
#br-app .banner{display:flex;align-items:center;gap:10px;margin-top:10px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600}
#br-app .banner span{flex:1;min-width:0}
#root #br-app .clr{height:34px;padding:0 14px;border-radius:17px;background:var(--sf);color:var(--ac);font-weight:750;font-size:14px;flex:none}
#br-app .week{margin-top:10px;padding:14px 14px 10px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#br-app .week .wh{display:flex;align-items:baseline;justify-content:space-between;font-size:13px;font-weight:650;color:var(--mu)}
#br-app .week .wh b{font-size:15px;color:var(--tx);font-weight:760}
#br-app .bars{display:grid;grid-template-columns:repeat(7,1fr);gap:8px;align-items:end;height:96px;margin-top:10px}
#br-app .bars .bc{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;gap:6px;min-width:0}
#br-app .bars .bv{font-size:11px;font-weight:700;color:var(--mu);height:13px}
#br-app .bars i{display:block;width:100%;max-width:30px!important;border-radius:9px;background:var(--ac-soft);transform-origin:bottom}
#br-app .bars i.has{background:linear-gradient(180deg,var(--aq),var(--ac))}
#br-app .bars .bd{font-size:12px;font-weight:700;color:var(--mu)}
#br-app .bars .bc.tod .bd{color:var(--ac)}
#br-app .recent{margin-top:10px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden}
#br-app .rrow{display:flex;align-items:center;gap:12px;padding:11px 14px;min-height:62px}
#br-app .scroll.anim :is(.hero,.pat,.stat,.recent .rrow){animation:br-in .45s both}
#br-app .scroll.anim .bars i{animation:br-grow .6s cubic-bezier(.2,.8,.2,1) both}
#br-app .rrow+.rrow{border-top:1px solid var(--hair)}
#br-app .rrow .gl{width:36px;height:36px;flex:none;border-radius:12px;background:var(--sf2);display:grid;place-items:center}
#br-app .rrow .gl svg{width:24px;height:24px}
#br-app .rrow .tt{flex:1;min-width:0}
#br-app .rrow .tt b{display:flex;align-items:center;min-width:0;font-size:15px;font-weight:700;white-space:nowrap}
#br-app .rrow .tt .nm{min-width:0;overflow:hidden;text-overflow:ellipsis}
#br-app .rrow .tt small{display:block;font-size:13px;color:var(--mu);font-weight:560;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#br-app .rrow .dv{flex:none;text-align:right;font-size:15px;font-weight:760;white-space:nowrap}
#br-app .rrow .dv small{display:block;font-size:12px;font-weight:600;color:var(--mu)}
#br-app .chip{display:inline-block;margin-right:6px;padding:0 6px;border-radius:7px;background:var(--ac-soft);color:var(--ac);font-size:10.5px;line-height:17px;font-weight:750;letter-spacing:.04em;vertical-align:1px;text-transform:uppercase}
#br-app .chip.pt{background:color-mix(in srgb,var(--mu) 18%,transparent);color:var(--mu)}
#br-app .empty{margin-top:10px;padding:18px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#br-app .empty b{display:block;font-size:17px;font-weight:760}
#br-app .empty p{margin:6px 0 14px;color:var(--mu);font-size:14px;line-height:1.4}
#root #br-app .cta{height:46px;padding:0 20px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:760;font-size:15px}
#br-app .err{margin-top:18px;padding:20px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#br-app .err b{display:block;font-size:17px}
#br-app .err p{margin:6px 0 14px;color:var(--mu);font-size:14px}
#br-app .sk{background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:br-sh 1.3s linear infinite}
#br-app .foot{margin:22px 4px 0;text-align:center;font-size:12.5px;color:var(--mu);line-height:1.45}
/* running */
#br-app .run{position:absolute;inset:0;z-index:15;display:none;flex-direction:column;background:linear-gradient(180deg,var(--run1),var(--run2));padding:12px 16px max(20px,env(safe-area-inset-bottom));opacity:0;transition:opacity .35s}
#root #br-app .run{max-width:none!important}
#br-app .run.show{display:flex}
#br-app .run.vis{opacity:1}
#br-app .rtop{display:flex;align-items:center;gap:10px;padding:2px 0 0}
#br-app .rtop .rt{flex:1;min-width:0}
#br-app .rtop .rt b{display:block;font-size:17px;font-weight:760;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#br-app .rtop .rt small{display:block;font-size:13px;color:var(--mu);font-weight:620;white-space:nowrap}
#br-app .rmid{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px}
#br-app .rstage{position:relative;width:min(84vw,44vh,340px);aspect-ratio:1;flex:none}
#br-app .rstage .num{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none;color:#fff;font-family:"SF Pro Rounded",-apple-system,system-ui,sans-serif;font-size:clamp(28px,11vw,54px);font-weight:760;letter-spacing:-.03em;text-shadow:0 2px 12px rgba(0,40,90,.25)}
#br-app .rlabel{text-align:center;min-height:70px}
#br-app .rlabel .ph{display:block;font-size:clamp(24px,8vw,34px);font-weight:800;letter-spacing:-.02em;white-space:nowrap;transition:color .5s}
#br-app .rlabel .ph.swap{animation:br-ph .5s cubic-bezier(.2,.8,.2,1)}
#br-app .rlabel small{display:block;margin-top:4px;font-size:15px;color:var(--mu);font-weight:560;white-space:nowrap}
#br-app .rbot{flex:none}
#br-app .rprog{height:6px;border-radius:3px;background:var(--hair);overflow:hidden}
#br-app .rprog i{display:block;height:100%;width:0;border-radius:3px;background:linear-gradient(90deg,var(--aq),var(--ac))}
#br-app .rtime{display:flex;justify-content:space-between;margin-top:7px;font-size:13px;font-weight:650;color:var(--mu)}
#br-app .rbtns{display:flex;gap:10px;margin-top:14px}
#root #br-app .end{flex:0 0 96px;height:56px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-weight:720;font-size:16px}
#root #br-app .pp{flex:1;height:56px;border-radius:20px;display:flex;align-items:center;justify-content:center;gap:9px;background:linear-gradient(135deg,var(--aq),var(--ac));color:var(--ac-ink);font-weight:780;font-size:17px;box-shadow:0 10px 24px color-mix(in srgb,var(--ac) 30%,transparent)}
#br-app .run.paused .rstage{opacity:.55;transition:opacity .3s}
#br-app .done{flex:1;min-height:0;display:none;flex-direction:column;align-items:stretch;text-align:center}
#br-app .done .dmain{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px}
#br-app .run.fin .done{display:flex}
#br-app .run.fin .rmid,#br-app .run.fin .rbot{display:none}
#br-app .done .badge{width:116px;height:116px;border-radius:50%;display:grid;place-items:center;color:#fff;background:radial-gradient(circle at 35% 30%,var(--o1),var(--o2));box-shadow:0 18px 40px color-mix(in srgb,var(--ac) 35%,transparent);animation:br-pop .6s cubic-bezier(.2,1.4,.4,1) both;margin-bottom:12px}
#br-app .done .badge .ic{width:54px;height:54px;stroke-width:2.6}
#br-app .done h2{margin:0;font-size:28px;font-weight:800;letter-spacing:-.02em}
#br-app .done p{margin:0;color:var(--mu);font-size:15px;font-weight:560}
#br-app .done .dstats{display:flex;gap:10px;margin:18px 0 6px}
#br-app .done .dstats div{min-width:96px;padding:10px 12px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#br-app .done .dstats b{display:block;font-size:24px;font-weight:800;letter-spacing:-.02em}
#br-app .done .dstats small{font-size:12px;font-weight:650;color:var(--mu);white-space:nowrap}
#br-app .done .dbtns{display:flex;gap:10px;width:100%;padding-top:12px}
#root #br-app .ghost{flex:0 0 120px;height:56px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-weight:720;font-size:16px}
#br-app .done .dbtns .pp{flex:1}
/* sheet */
#br-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #br-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#br-app .layer.show{display:block}
#br-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#br-app .layer.open .scrim{opacity:1}
#root #br-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(14px,env(safe-area-inset-bottom));overflow:hidden}
#root #br-app .layer.open .panel{transform:translateY(0)}
#root #br-app .panel.drag{transition:none}
#br-app .grab{flex:none;height:22px;display:grid;place-items:center;touch-action:none;cursor:grab}
#br-app .grab i{width:38px;height:5px;border-radius:3px;background:var(--hair)}
#br-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 18px 8px}
#br-app .shd{display:flex;align-items:center;gap:10px;padding:2px 0 10px;touch-action:none}
#br-app .shd b{flex:1;font-size:20px;font-weight:780}
#br-app .cprev{display:flex;align-items:center;gap:14px;padding:12px 14px;border-radius:20px;background:linear-gradient(165deg,var(--hero1),var(--hero2))}
#br-app .cprev svg{width:64px;height:64px;flex:none}
#br-app .cprev b{display:block;font-size:22px;font-weight:800;letter-spacing:.01em}
#br-app .cprev small{display:block;color:var(--mu);font-size:13.5px;font-weight:600}
#br-app .steps{margin-top:8px}
#br-app .srow{display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--hair)}
#br-app .srow:last-child{border-bottom:0}
#br-app .srow i{width:10px;height:10px;border-radius:50%;background:var(--c);flex:none}
#br-app .srow .sl{flex:1;min-width:0}
#br-app .srow .sl b{display:block;font-size:16px;font-weight:700}
#br-app .srow .sl small{display:block;font-size:12.5px;color:var(--mu);font-weight:560;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#br-app .snote{margin:6px 0 0;font-size:12.5px;color:var(--mu);font-weight:560;text-align:center}
#root #br-app .step{width:44px;height:44px;border-radius:22px;background:var(--sf2);display:grid;place-items:center;color:var(--ac)}
#root #br-app .step:disabled{opacity:.35}
#br-app .srow .sv{width:52px;text-align:center;font-size:22px;font-weight:800}
#br-app .srow .sv small{font-size:12px;color:var(--mu);font-weight:650;margin-left:1px}
#root #br-app .save{width:100%;height:54px;margin-top:10px;border-radius:20px;background:var(--ac);color:var(--ac-ink);font-weight:780;font-size:17px}
#br-app .hday{margin:14px 2px 6px;font-size:13px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#br-app .hlist{border-radius:20px;background:var(--sf2);overflow:hidden}
#br-app .hlist .rrow .gl{background:var(--sf)}
#root #br-app .rrow .del{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;color:var(--mu);flex:none;margin-right:-8px}
/* toast + fx */
#root #br-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:50px;border-radius:24px;background:var(--toast);color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #br-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#br-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:8px}
#root #br-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#8fd8ff;font-weight:750}
#root #br-app .toast.noact button{display:none}
#br-app .toast.noact{padding-right:16px}
#root #br-app canvas.fx{position:absolute;inset:0;width:100%;height:100%;max-width:none!important;max-height:none!important;pointer-events:none;z-index:40}
/* compact card */
#br-app.compact .scroll{display:flex;flex-direction:column;padding:10px 12px 12px}
#br-app.compact :is(.sec,.pats,.stats,.banner,.week,.recent,.empty,.foot,.legend,.lens),#br-app.compact .hd .sub,#br-app.compact .hero::before{display:none}
#br-app.compact h1{font-size:22px}
#br-app.compact .eyebrow{font-size:11px}
#br-app.compact .hd{padding:0}
#root #br-app.compact .hd .iconbtn{width:38px;height:38px}
#br-app.compact .hero{display:grid;grid-template-columns:auto minmax(0,1fr);grid-template-rows:auto auto 1fr;column-gap:14px;flex:1 1 auto;align-items:center;margin-top:10px;padding:12px 14px;border-radius:24px}
#br-app.compact .hero .htop{grid-column:2;display:block}
#br-app.compact .hero .pn{display:block;font-size:17px}
#br-app.compact .hero .cy{display:block;font-size:12.5px;margin-top:1px}
#br-app.compact .stagebox{grid-row:1/4;grid-column:1;width:min(164px,40vw,calc(100vh - 110px));margin:0}
#br-app.compact .ctoday{display:block}
#br-app .ctoday{display:none;grid-column:2;margin-top:6px;font-size:13px;color:var(--mu);font-weight:600}
#br-app .ctoday b{color:var(--tx);font-size:20px;font-weight:800;margin-right:3px}
#root #br-app.compact .begin{grid-column:2;align-self:end;height:46px;font-size:15px;border-radius:16px}
#br-app.compact .begin small{display:none}
#br-app.compact .rtop{display:none}
#br-app.compact .run{padding:8px 12px 10px}
#br-app.compact .rmid{flex-direction:row;gap:14px}
#br-app.compact .rstage{width:min(44vw,170px,calc(100vh - 136px))}
#br-app.compact .rlabel{text-align:left;min-height:0}
#br-app.compact .rlabel small{white-space:normal}
#br-app.compact .rbtns{margin-top:8px}
#root #br-app.compact :is(.pp,.end,.ghost){height:44px}
#br-app.compact .done .badge{width:64px;height:64px;margin-bottom:4px}
#br-app.compact .done .badge .ic{width:32px;height:32px}
#br-app.compact .done h2{font-size:20px}
#br-app.compact .done .dstats{display:none}
@keyframes br-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes br-idle{0%,100%{transform:scale(.62)}50%{transform:scale(1)}}
@keyframes br-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes br-grow{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes br-ph{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes br-pop{from{opacity:0;transform:scale(.5)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){#br-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="run" aria-live="polite">
  <div class="rtop"><div class="rt"><b class="rname"></b><small class="rcyc"></small></div>
    <button class="iconbtn" data-act="snd" aria-label="Sound cues"></button>${canVib ? '<button class="iconbtn" data-act="vib" aria-label="Vibration"></button>' : ''}</div>
  <div class="rmid"><div class="rstage" data-act="pause"></div><div class="rlabel"><span class="ph"></span><small class="hint"></small></div></div>
  <div class="rbot"><div class="rprog"><i></i></div><div class="rtime"><span class="el">0:00</span><span class="left"></span></div>
    <div class="rbtns"><button class="end" data-act="end">End</button><button class="pp" data-act="pause"></button></div></div>
  <div class="done"></div>
</div>
<div class="layer"><div class="scrim" data-act="close"></div><div class="panel" role="dialog" aria-modal="true"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const runEl = app.querySelector('.run')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const toastEl = app.querySelector('.toast')

  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520) }
  sizeCheck()
  try { const ro = new ResizeObserver(() => sizeCheck()); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // skeleton — painted before the first await
  const skeleton = `
<div class="hd"><div class="t"><div class="sk" style="width:130px;height:12px;border-radius:6px"></div><div class="sk" style="width:150px;height:34px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:190px;height:12px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:44px;height:44px;border-radius:50%"></div></div>
<div class="sk" style="height:430px;margin-top:16px;border-radius:28px"></div>
<div class="pats" style="margin-top:46px">${'<div class="sk" style="height:112px;border-radius:22px"></div>'.repeat(2)}</div>`
  scroller.innerHTML = skeleton

  // ───────────────────────── stage (SVG) ─────────────────────────
  // viewBox 300. Ring track r=128; box track a rounded square 30..270 with r=46 corners.
  // The box path starts mid bottom-left corner and runs clockwise, so each quarter (one side +
  // two half-corners) is one phase of box breathing: up = in, across = hold, down = out…
  const B0 = 30, B1 = 270, BR = 46, RR = 128
  const boxPath = (() => {
    const h = BR * Math.SQRT1_2
    const s = [B0 + BR - h, B1 - BR + h]
    return `M${s[0]} ${s[1]}A${BR} ${BR} 0 0 1 ${B0} ${B1 - BR}L${B0} ${B0 + BR}A${BR} ${BR} 0 0 1 ${B0 + BR} ${B0}L${B1 - BR} ${B0}A${BR} ${BR} 0 0 1 ${B1} ${B0 + BR}L${B1} ${B1 - BR}A${BR} ${BR} 0 0 1 ${B1 - BR} ${B1}L${B0 + BR} ${B1}A${BR} ${BR} 0 0 1 ${s[0]} ${s[1]}`
  })()
  const ringPath = `M150 ${150 - RR}A${RR} ${RR} 0 1 1 150 ${150 + RR}A${RR} ${RR} 0 1 1 150 ${150 - RR}`
  function trackPoint(shape, f) {
    f = ((f % 1) + 1) % 1
    if (shape !== 'box') { const a = -Math.PI / 2 + f * Math.PI * 2; return [150 + RR * Math.cos(a), 150 + RR * Math.sin(a)] }
    const L = B1 - B0 - 2 * BR, A = (Math.PI * BR) / 4, Q = L + 2 * A
    const q = Math.min(3, Math.floor(f * 4)), d = (f * 4 - q) * Q
    let x, y
    if (d < A) { const a = (3 * Math.PI) / 4 + d / BR; x = B0 + BR + BR * Math.cos(a); y = B1 - BR + BR * Math.sin(a) }
    else if (d < A + L) { x = B0; y = B1 - BR - (d - A) }
    else { const a = Math.PI + (d - A - L) / BR; x = B0 + BR + BR * Math.cos(a); y = B0 + BR + BR * Math.sin(a) }
    for (let i = 0; i < q; i++) { const nx = 150 - (y - 150), ny = 150 + (x - 150); x = nx; y = ny }
    return [x, y]
  }
  let gid = 0
  function makeStage(host, opts = {}) {
    const id = 'brs' + (gid++)
    host.innerHTML = `<svg class="stage" viewBox="0 0 300 300" aria-hidden="true">
<defs><radialGradient id="${id}o" cx="38%" cy="32%" r="75%"><stop offset="0" stop-color="var(--o1)"/><stop offset="1" stop-color="var(--o2)"/></radialGradient>
<radialGradient id="${id}g"><stop offset="0" stop-color="var(--aq)" stop-opacity=".5"/><stop offset=".55" stop-color="var(--aq)" stop-opacity=".16"/><stop offset="1" stop-color="var(--aq)" stop-opacity="0"/></radialGradient></defs>
<path class="base" d=""/><g class="segs"></g>
<g class="rip"></g>
<g class="orbg"><circle class="glow" cx="150" cy="150" r="140" fill="url(#${id}g)"/><rect class="orb" fill="url(#${id}o)"/></g>
<g class="dotg"><circle class="halo" r="17" fill="#fff" opacity=".28"/><circle class="dot" r="8.5" fill="#fff" stroke-width="3.5"/></g>
</svg>${opts.num ? '<div class="num"></div>' : ''}`
    const svg = host.firstElementChild
    const q = (s) => svg.querySelector(s)
    const st = { svg, base: q('.base'), segs: q('.segs'), rip: q('.rip'), orbg: q('.orbg'), glow: q('.glow'), orb: q('.orb'), dotg: q('.dotg'), dot: q('.dot'), halo: q('.halo'), num: host.querySelector('.num'), pat: null, segEls: [], ripples: [] }
    for (let i = 0; i < 3; i++) { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('cx', 150); c.setAttribute('cy', 150); c.setAttribute('fill', 'none'); c.setAttribute('stroke-width', '2'); c.setAttribute('opacity', '0'); st.rip.appendChild(c) }
    return st
  }
  function setStagePattern(st, p) {
    st.pat = p
    const d = p.shape === 'box' ? boxPath : ringPath
    st.base.setAttribute('d', d)
    const T = cycleOf(p), gap = p.ph.length > 1 ? 1.6 : 0
    let a = 0
    st.segs.innerHTML = p.ph.map(([k, s]) => {
      const len = (s / T) * 100, off = a; a += len
      return `<path class="trk" d="${d}" pathLength="100" stroke="${phCol(k)}" stroke-dasharray="${Math.max(0.1, len - gap).toFixed(2)} 200" stroke-dashoffset="${(-(off + gap / 2)).toFixed(2)}"/>`
    }).join('')
    st.segEls = [...st.segs.children]
    st.svg.style.setProperty('--cyc', `${Math.max(6, Math.min(16, T))}s`)
    drawOrb(st, 0.85, -1)
  }
  function drawOrb(st, v, active) {
    const p = st.pat
    const r = 42 + 54 * v
    st.orb.setAttribute('x', (150 - r).toFixed(2)); st.orb.setAttribute('y', (150 - r).toFixed(2))
    st.orb.setAttribute('width', (2 * r).toFixed(2)); st.orb.setAttribute('height', (2 * r).toFixed(2))
    const rx = p && p.shape === 'box' ? r * 0.46 : r
    st.orb.setAttribute('rx', rx.toFixed(2))
    st.glow.setAttribute('r', (r * 1.55 + 10).toFixed(1))
    st.glow.setAttribute('opacity', (0.55 + 0.45 * v).toFixed(3))
    if (active >= 0) st.segEls.forEach((e, i) => e.setAttribute('opacity', i === active ? '1' : '.32'))
    else st.segEls.forEach((e) => e.removeAttribute('opacity'))
  }
  function drawDot(st, f, color) {
    const [x, y] = trackPoint(st.pat?.shape, f)
    st.dotg.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)})`)
    st.dot.setAttribute('stroke', color)
    st.halo.setAttribute('fill', color)
  }

  // ───────────────────────── data ─────────────────────────
  const sessions = new Map()
  let loaded = false
  let today = keyOf(todayD())
  function sanitize(v) {
    if (!v || typeof v !== 'object' || !v.id) return null
    const at = Number(v.at), secs = Number(v.secs)
    if (!Number.isFinite(at) || !Number.isFinite(secs)) return null
    return { id: String(v.id), at, day: /^\d{4}-\d{2}-\d{2}$/.test(v.day) ? v.day : keyOf(new Date(at)), pat: String(v.pat || 'box'), name: String(v.name || 'Breathing').slice(0, 40), rhythm: String(v.rhythm || '').slice(0, 20), secs: Math.max(0, secs), breaths: Math.max(0, Number(v.breaths) || 0), done: !!v.done, sample: !!v.sample }
  }
  async function put(s) {
    try { await ctx.store.put('s:' + s.id, s); return true } catch { toast('Couldn’t save — it’s kept on this screen for now'); return false }
  }
  async function del(id) { try { await ctx.store.delete('s:' + id) } catch {} }
  function samples() {
    const T = todayD(), out = []
    const plan = [[-6, 7, 42, 'box', 3], [-5, 22, 18, '478', 3], [-4, 8, 5, 'box', 5], [-4, 13, 30, 'coherent', 1], [-3, 22, 41, '478', 3], [-2, 7, 55, 'coherent', 5], [-1, 12, 10, 'box', 3], [-1, 21, 47, '478', 1]]
    for (const [o, h, m, k, min] of plan) {
      const d = addDays(T, o), at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime()
      const p = pattern(k), br = cyclesFor(p, min)
      out.push({ id: 'ex' + uid(), at, day: keyOf(d), pat: k, name: p.name, rhythm: rhythmOf(p), secs: br * cycleOf(p), breaths: br, done: true, sample: true })
    }
    return out
  }
  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    sessions.clear()
    let seeded = false
    for (const r of rows || []) {
      const k = String(r?.key || '')
      if (k === 'meta') { seeded = !!r.value?.seeded; continue }
      if (k === 'custom') { custom = sanitizeCustom(r.value); continue }
      if (!k.startsWith('s:')) continue
      const s = sanitize(r.value)
      if (s) sessions.set(s.id, s)
    }
    if (!seeded) {
      if (!sessions.size) for (const s of samples()) { sessions.set(s.id, s); put(s) }
      Promise.resolve().then(() => ctx.store.put('meta', { seeded: true })).catch(() => {})
    }
    loaded = true
    renderHome(true)
  }
  function showError(e) {
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(todayD()))}</div><h1>Breathe</h1></div></div>
<div class="err"><b>Couldn’t load your sessions</b><p>${esc(e?.message || 'Something went wrong.')}</p><button class="cta" data-act="retry">Retry</button></div>`
  }

  // ───────────────────────── stats ─────────────────────────
  function stats() {
    const list = [...sessions.values()]
    const days = new Set(list.map((s) => s.day))
    const T = todayD()
    let streak = 0
    let d = days.has(today) ? T : addDays(T, -1)
    while (days.has(keyOf(d))) { streak++; d = addDays(d, -1) }
    const week = []
    for (let i = 6; i >= 0; i--) {
      const k = keyOf(addDays(T, -i))
      const ss = list.filter((s) => s.day === k)
      week.push({ k, min: ss.reduce((a, s) => a + s.secs, 0) / 60, n: ss.length })
    }
    const todayN = list.filter((s) => s.day === today).length
    const weekMin = week.reduce((a, w) => a + w.min, 0)
    return { list, streak, week, todayN, weekMin, hasToday: days.has(today), samples: list.some((s) => s.sample), total: list.length }
  }
  const dayWord = (k) => k === today ? 'Today' : k === keyOf(addDays(todayD(), -1)) ? 'Yesterday' : fmtLong.format(parseKey(k))
  function glyph(k, size = 24) {
    const p = pattern(k), col = k === '478' ? C.li : k === 'coherent' ? C.aq : k === 'custom' ? C.rest : C.ac
    const inner = p.shape === 'box'
      ? `<rect x="4" y="4" width="16" height="16" rx="5" fill="none" stroke="${col}" stroke-width="2.4"/><rect x="9" y="9" width="6" height="6" rx="2" fill="${col}"/>`
      : `<circle cx="12" cy="12" r="8.5" fill="none" stroke="${col}" stroke-width="2.4" stroke-dasharray="${k === '478' ? '9 3' : k === 'coherent' ? '24 3' : '5 3'}"/><circle cx="12" cy="12" r="3.5" fill="${col}"/>`
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${inner}</svg>`
  }
  function rowHTML(s, i, withDel) {
    const t = fmtTime.format(new Date(s.at))
    return `<div class="rrow" style="animation-delay:${Math.min(i, 6) * 45}ms"><span class="gl">${glyph(s.pat)}</span>
<span class="tt"><b><span class="nm">${esc(s.name)}</span></b><small>${s.sample ? '<span class="chip">Example</span>' : s.done ? '' : '<span class="chip pt">Partial</span>'}${withDel ? esc(t) : s.day === today ? 'Today, ' + esc(t) : esc(dayWord(s.day))}</small></span>
<span class="dv">${esc(dur(s.secs))}<small>${plural(s.breaths, 'breath', 'breaths')}</small></span>${withDel ? `<button class="del" data-del="${esc(s.id)}" aria-label="Delete session">${ic(I.trash)}</button>` : ''}</div>`
  }

  // ───────────────────────── home ─────────────────────────
  let heroStage = null
  function greeting() { const h = new Date().getHours(); return h < 5 ? 'Late night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening' }
  function renderHome(first) {
    if (!loaded) return
    today = keyOf(todayD())
    const p = pattern(patK), st = stats(), T = cycleOf(p), br = cyclesFor(p, lenM)
    const sub = st.todayN
      ? `${plural(st.todayN, 'session', 'sessions')} today${st.streak > 1 ? ` · ${ic(I.flame)}${st.streak}-day streak` : ''}`
      : st.streak ? `${ic(I.flame)}${st.streak}-day streak · keep it going today` : 'A minute is enough to reset'
    const maxMin = Math.max(5, ...st.week.map((w) => w.min))
    const recent = st.list.sort((a, b) => b.at - a.at).slice(0, 4)
    const wdays = st.week.filter((w) => w.n).length
    scroller.innerHTML = `
<div class="hd"><div class="t"><div class="eyebrow">${esc(greeting())} · ${esc(fmtLong.format(todayD()))}</div><h1>Breathe</h1><div class="sub">${sub}</div></div>
<button class="iconbtn${snd ? ' on' : ''}" data-act="snd" aria-pressed="${snd}" aria-label="Sound cues">${ic(snd ? I.snd : I.mute)}</button></div>
<section class="hero">
  <div class="htop"><span class="pn">${esc(p.name)}</span><span class="cy">${sec(T)} s per breath</span></div>
  <div class="ctoday"><b>${nf.format(st.todayN)}</b>${st.todayN === 1 ? 'session' : 'sessions'} today</div>
  <div class="stagebox idle"></div>
  <div class="legend">${p.ph.map(([k, s]) => `<span style="--c:${phCol(k)}"><i></i>${SHORT[k]} ${s}s</span>`).join('')}</div>
  <div class="lens" role="radiogroup" aria-label="Session length">${LENS.map((m) => `<button class="len${m === lenM ? ' on' : ''}" data-len="${m}" role="radio" aria-checked="${m === lenM}">${m} min</button>`).join('')}</div>
  <button class="begin" data-act="begin">${ic(I.play)}Begin<small>· ${lenM} min · ${plural(br, 'breath', 'breaths')}</small></button>
</section>
<div class="sec"><h2>Patterns</h2></div>
<div class="pats">${BASE.map((b, i) => { const q = pattern(b.k); return `<button class="pat${b.k === patK ? ' on' : ''}" data-pat="${b.k}" style="animation-delay:${i * 50}ms" aria-pressed="${b.k === patK}">
  <span class="gl">${glyph(b.k, 34)}</span><b>${esc(b.short)}</b><span class="r">${esc(rhythmOf(q))}</span><small>${esc(b.tag)}</small>${b.k === 'custom' ? `<span class="ed" data-act="custom" role="button" aria-label="Edit your rhythm">${ic(I.edit)}</span>` : ''}</button>` }).join('')}</div>
<div class="sec"><h2>Your practice</h2>${st.total ? `<small>${plural(st.total, 'session', 'sessions')}</small>` : ''}</div>
${st.total ? `
<div class="stats">
  <div class="stat"><b data-tw="${st.todayN}">${nf.format(st.todayN)}</b><small>Today</small></div>
  <div class="stat st" style="animation-delay:50ms"><b data-tw="${st.streak}">${nf.format(st.streak)}</b><small>Day streak</small></div>
  <div class="stat" style="animation-delay:100ms"><b><span data-tw="${Math.round(st.weekMin)}">${nf.format(Math.round(st.weekMin))}</span><span class="u">min</span></b><small>This week</small></div>
</div>
${st.samples ? `<div class="banner"><span>These are example sessions so you can see how it looks.</span><button class="clr" data-act="clear-ex">Clear</button></div>` : ''}
<div class="week"><div class="wh"><span>Last 7 days</span><span><b>${wdays}</b> of 7 days</span></div>
  <div class="bars">${st.week.map((w, i) => `<div class="bc${w.k === today ? ' tod' : ''}"><span class="bv">${w.min >= 0.5 ? Math.round(w.min) : ''}</span><i class="${w.n ? 'has' : ''}" style="height:${w.n ? Math.max(10, (w.min / maxMin) * 64) : 6}px;animation-delay:${i * 40}ms"></i><span class="bd">${esc(fmtWd.format(parseKey(w.k)))}</span></div>`).join('')}</div></div>
<div class="sec"><h2>Recent</h2><button class="seeall" data-act="history">See all</button></div>
<div class="recent">${recent.map((s, i) => rowHTML(s, i, false)).join('')}</div>` : `
<div class="empty"><b>No sessions yet</b><p>Every session you finish is counted here: today, your streak and your minutes this week.</p><button class="cta" data-act="taster">Try one minute</button></div>`}
<p class="foot">Breathe gently and never strain. If you feel light-headed, stop and breathe normally.</p>`
    scroller.classList.toggle('anim', !!first)
    heroStage = makeStage(scroller.querySelector('.stagebox'))
    setStagePattern(heroStage, p)
    if (reduced) heroStage.svg.closest('.stagebox').classList.remove('idle')
    if (first) scroller.querySelectorAll('[data-tw]').forEach((el) => tweenNum(el, Number(el.dataset.tw)))
  }

  // ───────────────────────── one rAF loop (session stage + fx) ─────────────────────────
  const fx = new Set()
  let raf = 0, lastDraw = 0
  const wantsFrame = () => !ctx.paused && ((run && !run.pausedAt && !run.fin) || fx.size > 0)
  function loop(now) {
    if (run && !run.fin) drawRun()
    for (const t of [...fx]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { fx.delete(t); try { t.end?.() } catch {} }
    }
    raf = wantsFrame() ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && wantsFrame()) raf = requestAnimationFrame(loop) }
  const stopFx = () => { for (const t of fx) { try { t.end?.() } catch {} } fx.clear() }
  cleanups.push(() => { cancelAnimationFrame(raf); raf = 0; stopFx() })
  function tweenNum(el, to) {
    if (!el) return
    if (reduced || to < 3) { el.textContent = nf.format(to); return }
    let t0 = 0
    fx.add({ step(now) { if (!t0) t0 = now; const p = Math.min(1, (now - t0) / 700); el.textContent = nf.format(Math.round(to * (1 - Math.pow(1 - p, 3)))); return p < 1 }, end() { el.textContent = nf.format(to) } })
    kick()
  }
  let fxCanvas = null
  function bloom(x, y) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = H * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = [C.aq, C.ac, C.li, '#ffffff']
    const ps = Array.from({ length: 70 }, () => {
      const a = Math.random() * Math.PI * 2, v = 1.2 + Math.random() * 3.6
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.8, r: 2 + Math.random() * 3.5, c: pal[(Math.random() * pal.length) | 0], life: 1, dl: 0.006 + Math.random() * 0.01 }
    })
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(3, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vx *= 0.985; p.vy = p.vy * 0.985 - 0.012 * dt
          p.x += p.vx * dt; p.y += p.vy * dt; p.life -= p.dl * dt
          if (p.life <= 0) continue
          alive++
          g.globalAlpha = Math.max(0, p.life) * 0.9
          g.fillStyle = p.c
          g.beginPath(); g.arc(p.x, p.y, p.r * (0.5 + p.life * 0.5), 0, Math.PI * 2); g.fill()
        }
        g.globalAlpha = 1
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, H) }
    })
    kick()
  }

  // ───────────────────────── cues ─────────────────────────
  let actx = null
  function ensureAudio() {
    if (!snd) return
    try {
      if (!actx) { const A = window.AudioContext || window.webkitAudioContext; if (A) actx = new A() }
      actx?.resume?.().catch(() => {})
    } catch { actx = null }
  }
  cleanups.push(() => { try { actx?.close?.() } catch {} })
  function cue(k) {
    if (vib && canVib) { try { navigator.vibrate(k === 'in' ? 28 : k === 'out' ? [14, 60, 14] : 10) } catch {} }
    if (!snd || !actx || actx.state === 'closed') return
    try {
      const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain()
      const f = { in: [262, 392], hold: [440, 440], out: [392, 262], rest: [330, 330], end: [523, 784] }[k] || [440, 440]
      o.type = 'sine'; o.frequency.setValueAtTime(f[0], t); o.frequency.exponentialRampToValueAtTime(f[1], t + 0.9)
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(k === 'end' ? 0.09 : 0.06, t + 0.08); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4)
      o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + 1.5)
    } catch {}
  }

  // ───────────────────────── session ─────────────────────────
  // run: { p, T (cycle s), cycles, total (s), at (ms), lead (s), pausedAt, pausedMs, lastKey, fin }
  let run = null, runStage = null, tickT = 0
  const LEAD = 3
  const runT = () => run ? ((run.pausedAt || Date.now()) - run.at - run.pausedMs) / 1000 - run.lead : 0
  function phaseAt(t) {
    const p = run.p, T = run.T
    const c = Math.floor(t / T), tc = t - c * T
    let a = 0
    for (let i = 0; i < p.ph.length; i++) {
      const [k, s] = p.ph[i]
      if (tc < a + s || i === p.ph.length - 1) { const u = Math.min(1, (tc - a) / s); return { i, k, s, u, c, tc } }
      a += s
    }
    return { i: 0, k: 'in', s: 1, u: 0, c, tc }
  }
  const volume = (ph) => ph.k === 'in' ? ease(ph.u) : ph.k === 'hold' ? 1 : ph.k === 'out' ? 1 - ease(ph.u) : 0
  function ripple(color) {
    if (reduced || !runStage) return
    runStage.ripples.push({ t0: performance.now(), color })
    if (runStage.ripples.length > 3) runStage.ripples.shift()
  }
  function drawRun() {
    if (!run || !runStage) return
    lastDraw = performance.now()
    const t = runT()
    const ph = runEl.querySelector('.ph'), hint = runEl.querySelector('.hint')
    if (t < 0) {
      const n = Math.ceil(-t)
      drawOrb(runStage, 0.08 + 0.06 * Math.sin(-t * Math.PI), -1)
      drawDot(runStage, 0, phCol(run.p.ph[0][0]))
      runStage.num.textContent = n
      const lk = run.pausedAt ? 'lead-paused' : 'lead'
      if (run.lastKey !== lk) {
        run.lastKey = lk
        ph.textContent = run.pausedAt ? 'Paused' : 'Get comfortable'; ph.style.color = ''
        hint.textContent = run.pausedAt ? 'Resume whenever you’re ready' : 'Sit tall, soften your jaw'
        ph.classList.remove('swap'); void ph.offsetWidth; ph.classList.add('swap')
      }
      runEl.querySelector('.rcyc').textContent = `Starting in ${n}`
      runEl.querySelector('.rprog i').style.width = '0%'
      runEl.querySelector('.el').textContent = '0:00'
      runEl.querySelector('.left').textContent = `${clock(run.total)} total`
      return
    }
    if (t >= run.total) { finish(true); return }
    const P = phaseAt(t)
    const v = volume(P)
    drawOrb(runStage, v, P.i)
    drawDot(runStage, P.tc / run.T, phCol(P.k))
    runStage.num.textContent = Math.max(1, Math.ceil(P.s - P.u * P.s - 1e-6))
    const key = run.pausedAt ? 'paused' : P.c + ':' + P.i
    if (run.pausedAt && run.lastKey !== key) {
      run.lastKey = key
      ph.textContent = 'Paused'; ph.style.color = ''; hint.textContent = 'Resume whenever you’re ready'
      ph.classList.remove('swap'); void ph.offsetWidth; ph.classList.add('swap')
    } else if (run.lastKey !== key) {
      run.lastKey = key
      ph.textContent = LABEL[P.k]; ph.style.color = phCol(P.k); hint.textContent = HINT[P.k]
      ph.classList.remove('swap'); void ph.offsetWidth; ph.classList.add('swap')
      if (P.k === 'in' || P.k === 'out') ripple(phCol(P.k))
      cue(P.k)
    }
    // ripples
    const now = performance.now()
    runStage.rip.childNodes.forEach((c, i) => {
      const r = runStage.ripples[i]
      if (!r) { c.setAttribute('opacity', '0'); return }
      const q = (now - r.t0) / 2400
      if (q >= 1) { c.setAttribute('opacity', '0'); return }
      c.setAttribute('r', (60 + q * 90).toFixed(1)); c.setAttribute('stroke', r.color); c.setAttribute('opacity', ((1 - q) * 0.55).toFixed(3))
    })
    runEl.querySelector('.rcyc').textContent = `Breath ${nf.format(Math.min(run.cycles, P.c + 1))} of ${nf.format(run.cycles)}`
    runEl.querySelector('.rprog i').style.width = `${((t / run.total) * 100).toFixed(2)}%`
    runEl.querySelector('.el').textContent = clock(t)
    runEl.querySelector('.left').textContent = `${clock(run.total - t)} left`
  }
  function startTick() {
    clearInterval(tickT)
    tickT = setInterval(() => {
      if (!run || run.fin || ctx.paused) return
      if (run.pausedAt) return
      if (performance.now() - lastDraw > 180) drawRun()
      kick()
    }, 200)
  }
  cleanups.push(() => clearInterval(tickT))
  function paintRunButtons() {
    const pp = runEl.querySelector('.rbtns .pp')
    if (pp) pp.innerHTML = run?.pausedAt ? `${ic(I.play)}Resume` : `${ic(I.pause)}Pause`
    runEl.classList.toggle('paused', !!run?.pausedAt)
    const s = runEl.querySelector('[data-act=snd]'); if (s) { s.innerHTML = ic(snd ? I.snd : I.mute); s.classList.toggle('on', snd); s.setAttribute('aria-pressed', snd) }
    const vb = runEl.querySelector('[data-act=vib]'); if (vb) { vb.innerHTML = ic(I.vib); vb.classList.toggle('on', vib); vb.setAttribute('aria-pressed', vib) }
  }
  function begin(k, min) {
    if (k) { patK = k; ctx.setState?.({ pat: k }) }
    if (min) { lenM = min; ctx.setState?.({ len: min }) }
    ensureAudio()
    const p = pattern(patK), T = cycleOf(p), cycles = cyclesFor(p, lenM)
    run = { p, T, cycles, total: cycles * T, at: Date.now(), lead: reduced ? 1 : LEAD, pausedAt: 0, pausedMs: 0, lastKey: '', fin: false }
    runEl.classList.remove('fin', 'paused')
    runEl.querySelector('.done').innerHTML = ''
    runEl.querySelector('.rname').textContent = p.name.includes(rhythmOf(p)) ? p.name : `${p.name} · ${rhythmOf(p)}`
    runStage = makeStage(runEl.querySelector('.rstage'), { num: true })
    setStagePattern(runStage, p)
    runEl.classList.add('show')
    requestAnimationFrame(() => runEl.classList.add('vis'))
    setTimeout(() => runEl.classList.add('vis'), 60)
    paintRunButtons()
    drawRun()
    startTick()
    kick()
  }
  function togglePause(force) {
    if (!run || run.fin) return
    const want = force ?? !run.pausedAt
    if (want && !run.pausedAt) { run.pausedAt = Date.now(); clearInterval(tickT) }
    else if (!want && run.pausedAt) { run.pausedMs += Date.now() - run.pausedAt; run.pausedAt = 0; ensureAudio(); run.lastKey = ''; if (!ctx.paused) startTick() }
    paintRunButtons()
    drawRun()
    kick()
  }
  async function finish(completed) {
    if (!run || run.fin) return
    const t = Math.max(0, Math.min(run.total, runT()))
    run.fin = true
    clearInterval(tickT)
    const p = run.p
    const breaths = completed ? run.cycles : Math.floor(t / run.T)
    if (t < 20 && !completed) { closeRun(); toast('Too short to count — next time, stay a little longer'); return }
    const s = { id: uid(), at: run.at + run.lead * 1000, day: keyOf(new Date(run.at)), pat: p.k, name: p.name, rhythm: rhythmOf(p), secs: Math.round(t), breaths, done: !!completed }
    sessions.set(s.id, s)
    put(s)
    if (completed) cue('end')
    const st = stats()
    runEl.classList.add('fin'); runEl.classList.remove('paused')
    runEl.querySelector('.rcyc').textContent = completed ? `All ${plural(run.cycles, 'breath', 'breaths')} done` : 'Ended early'
    runEl.querySelector('.done').innerHTML = `
<div class="dmain"><div class="badge">${ic(I.check)}</div>
<h2>${completed ? (st.todayN > 1 ? 'Nicely done' : 'Session complete') : 'Saved'}</h2>
<p>${esc(dur(s.secs))} · ${plural(breaths, 'breath', 'breaths')} · ${esc(p.name)}</p>
<div class="dstats"><div><b>${nf.format(st.todayN)}</b><small>today</small></div><div><b>${nf.format(st.streak)}</b><small>day streak</small></div><div><b>${nf.format(Math.round(st.weekMin))}</b><small>min this week</small></div></div></div>
<div class="dbtns"><button class="ghost" data-act="again">Again</button><button class="pp" data-act="close-run">Done</button></div>`
    if (completed) {
      const b = runEl.querySelector('.badge').getBoundingClientRect(), a = app.getBoundingClientRect()
      setTimeout(() => bloom(b.left - a.left + b.width / 2, b.top - a.top + b.height / 2), 180)
    }
    renderHome(false)
  }
  function closeRun() {
    run = null
    clearInterval(tickT)
    runEl.classList.remove('vis')
    setTimeout(() => { if (!run) { runEl.classList.remove('show', 'fin', 'paused'); runEl.querySelector('.rstage').innerHTML = ''; runStage = null } }, 340)
  }

  // ───────────────────────── sheets ─────────────────────────
  let sheet = null, closeT = 0, draftC = null
  function openSheet(kind) {
    sheet = kind
    if (kind === 'custom') draftC = { ...custom }
    clearTimeout(toastT); toastEl.classList.remove('on'); undoFn = null
    paintSheet()
    clearTimeout(closeT)
    layer.classList.add('show')
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
    setTimeout(() => layer.classList.add('open'), 40)
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; sheet = null }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  function paintSheet() {
    if (sheet === 'custom') {
      const c = draftC
      const p = { shape: 'ring', ph: [['in', c.in], ['hold', c.h1], ['out', c.out], ['rest', c.h2]].filter((x) => x[1] > 0) }
      const T = cycleOf(p), bpm = 60 / T
      const R = 26
      let a = 0
      const arcs = p.ph.map(([k, s]) => { const len = (s / T) * 100, o = a; a += len; return `<circle cx="32" cy="32" r="${R}" fill="none" stroke="${phCol(k)}" stroke-width="7" pathLength="100" stroke-dasharray="${Math.max(0.1, len - 2.5)} 200" stroke-dashoffset="${-(o + 1.25)}" transform="rotate(-90 32 32)" stroke-linecap="round"/>` }).join('')
      const rows = [['in', 'in', 'Breathe in', 'through your nose', 2], ['h1', 'hold', 'Hold', 'lungs full', 0], ['out', 'out', 'Breathe out', 'slow and long', 2], ['h2', 'rest', 'Hold', 'lungs empty', 0]]
      sbody.innerHTML = `
<div class="shd"><b>Your rhythm</b><button class="iconbtn" data-act="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="cprev"><svg viewBox="0 0 64 64" aria-hidden="true">${arcs}<circle cx="32" cy="32" r="12" fill="var(--aq)" opacity=".85"/></svg><span><b>${p.ph.map((x) => x[1]).join(' · ')}</b><small>${sec(T)} s per breath</small><small>${sec(Math.round(bpm * 10) / 10)} breaths a minute</small></span></div>
<div class="steps">${rows.map(([f, k, l, h, lo]) => `<div class="srow" style="--c:${phCol(k)}"><i></i><span class="sl"><b>${l}</b><small>${h}</small></span>
<button class="step" data-step="${f}" data-d="-1" aria-label="Less" ${c[f] <= lo ? 'disabled' : ''}>${ic(I.minus)}</button><span class="sv">${c[f]}<small>s</small></span><button class="step" data-step="${f}" data-d="1" aria-label="More" ${c[f] >= 12 ? 'disabled' : ''}>${ic(I.plus)}</button></div>`).join('')}</div>
<p class="snote">Set a hold to 0 to skip it.</p>
<button class="save" data-act="save-custom">Use this rhythm</button>`
      return
    }
    if (sheet === 'history') {
      const list = [...sessions.values()].sort((a, b) => b.at - a.at)
      const groups = []
      for (const s of list) { const g = groups[groups.length - 1]; if (g && g.day === s.day) g.items.push(s); else groups.push({ day: s.day, items: [s] }) }
      sbody.innerHTML = `
<div class="shd"><b>All sessions</b><button class="iconbtn" data-act="close" aria-label="Close">${ic(I.x)}</button></div>
${groups.length ? groups.map((g) => `<div class="hday">${esc(g.day === today ? 'Today' : fmtDay.format(parseKey(g.day)))} · ${esc(dur(g.items.reduce((a, s) => a + s.secs, 0)))}</div><div class="hlist">${g.items.map((s, i) => rowHTML(s, i, true)).join('')}</div>`).join('')
    : '<div class="empty"><b>No sessions yet</b><p>Finish a session and it lands here.</p></div>'}`
    }
  }
  // swipe down to dismiss (on the grab bar and the sheet header)
  let drag = null
  const onDown = (e) => {
    if (!layer.classList.contains('open')) return
    if (!e.target.closest('.grab') && !(e.target.closest('.shd') && !e.target.closest('button'))) return
    drag = { y: e.clientY, dy: 0, id: e.pointerId }
    panel.classList.add('drag')
    try { panel.setPointerCapture(e.pointerId) } catch {}
  }
  const onMove = (e) => { if (!drag || e.pointerId !== drag.id) return; drag.dy = Math.max(0, e.clientY - drag.y); panel.style.transform = `translateY(${drag.dy}px)` }
  const onUp = (e) => {
    if (!drag || e.pointerId !== drag.id) return
    panel.classList.remove('drag')
    const dy = drag.dy; drag = null
    if (dy > 90) closeSheet(); else panel.style.transform = ''
  }
  panel.addEventListener('pointerdown', onDown)
  panel.addEventListener('pointermove', onMove)
  panel.addEventListener('pointerup', onUp)
  panel.addEventListener('pointercancel', onUp)

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.classList.toggle('noact', !undo)
    toastEl.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 5000 : 3200)
  }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act],[data-pat],[data-len],[data-step],[data-del]')
    if (!b || !app.contains(b)) return
    const act = b.dataset.act
    if (act === 'custom') { e.stopPropagation(); openSheet('custom'); return }
    if (b.dataset.pat) {
      const k = b.dataset.pat
      if (k === 'custom' && patK === 'custom') { openSheet('custom'); return }
      patK = k; ctx.setState?.({ pat: k }); renderHome(false); return
    }
    if (b.dataset.len) { lenM = Number(b.dataset.len); ctx.setState?.({ len: lenM }); renderHome(false); return }
    if (b.dataset.step) {
      const f = b.dataset.step, lo = f === 'in' || f === 'out' ? 2 : 0
      draftC[f] = Math.max(lo, Math.min(12, draftC[f] + Number(b.dataset.d)))
      paintSheet(); return
    }
    if (b.dataset.del) {
      const s = sessions.get(b.dataset.del); if (!s) return
      sessions.delete(s.id); del(s.id); paintSheet(); renderHome(false)
      toast('Session deleted', () => { sessions.set(s.id, s); put(s); if (sheet === 'history') paintSheet(); renderHome(false) })
      return
    }
    switch (act) {
      case 'retry': scroller.innerHTML = skeleton; load(); break
      case 'begin': begin(); break
      case 'taster': begin(patK, 1); break
      case 'pause': togglePause(); break
      case 'end': if (runT() <= 0) closeRun(); else finish(false); break
      case 'again': { const k = run?.p?.k; closeRun(); setTimeout(() => begin(k), 360); break }
      case 'close-run': closeRun(); break
      case 'snd': snd = !snd; ctx.setState?.({ snd }); if (snd) ensureAudio(); if (run) paintRunButtons(); else renderHome(false); toast(snd ? 'Soft tones on each phase' : 'Sound cues off'); break
      case 'vib': vib = !vib; ctx.setState?.({ vib }); paintRunButtons(); toast(vib ? 'Vibration on each phase' : 'Vibration off'); break
      case 'history': openSheet('history'); break
      case 'close': closeSheet(); break
      case 'save-custom': {
        custom = sanitizeCustom(draftC)
        Promise.resolve().then(() => ctx.store.put('custom', custom)).catch(() => toast('Couldn’t save your rhythm'))
        patK = 'custom'; ctx.setState?.({ pat: 'custom' }); closeSheet(); renderHome(false)
        break
      }
      case 'clear-ex': {
        const ex = [...sessions.values()].filter((s) => s.sample)
        ex.forEach((s) => { sessions.delete(s.id); del(s.id) })
        renderHome(false)
        toast(`${plural(ex.length, 'example', 'examples')} cleared`, () => { ex.forEach((s) => { sessions.set(s.id, s); put(s) }); renderHome(false) })
        break
      }
      case 'undo': { const f = undoFn; undoFn = null; toastEl.classList.remove('on'); f?.(); break }
    }
  })

  // host lifecycle: a session pauses when the screen goes away (you are not breathing with it)
  cleanups.push(ctx.onPause?.(() => { clearInterval(tickT); cancelAnimationFrame(raf); raf = 0; stopFx(); if (run && !run.fin && !run.pausedAt) togglePause(true) }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { if (!loaded) return; if (run && !run.fin) { if (!run.pausedAt) startTick(); drawRun() } else if (keyOf(todayD()) !== today && !run) renderHome(false) }) || (() => {}))
  cleanups.push(ctx.onThemeChange?.(() => {
    applyVars()
    renderHome(false)
    if (runStage?.pat) { setStagePattern(runStage, runStage.pat); if (run) { run.lastKey = ''; drawRun() } }
    if (sheet) paintSheet()
  }) || (() => {}))

  await load()
}
