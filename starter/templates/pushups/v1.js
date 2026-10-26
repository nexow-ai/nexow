// nexow:mobile-ready
// Push-ups — a tap rep counter (put the phone on the floor, touch the pad with your chest or
// nose) and an 18-session progressive plan placed by a max test, climbing a 6-week staircase.
//
// STORAGE (ctx.store — one key per workout, so devices merge cleanly)
//   s:<id>    -> { id, t (ms), kind: 'plan' | 'free' | 'test', pos?, sets: [reps], targets?: [reps], sample? }
//   plan      -> { max, pos (0–18), start (ms), sample? }   pos 18 = plan finished, final test due
//   settings  -> { goal (reps a day), rest (s), sound, vib }
//   meta      -> { seeded: true }   example workouts are only ever added once
// ctx.state keeps UI and the in-progress workout only (live, sel day, showAll).
// Example records carry sample:true and are removed in one tap from the banner.
// Days are LOCAL calendar days. The rest timer stores its end timestamp, so it stays exact
// across pause / background / reload.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('pu')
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
  // Signature: volt lime on ink slabs (a scoreboard look), chalk-white surfaces in light mode.
  let dark = false
  let P = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#10140a', 0.6) : mix(bg0, '#eef0e6', 0.85)
    const volt = dark ? '#c8f135' : '#b8e62a'
    const ink = dark ? mix(bg, '#ffffff', 0.06) : '#171a10'
    P = {
      bg, tx, volt, ink,
      sf: dark ? mix(bg, '#ffffff', 0.05) : '#ffffff',
      sf2: dark ? mix(bg, '#ffffff', 0.095) : mix('#ffffff', '#5b6b2a', 0.08),
      mu: mix(tx, bg, 0.45),
      hair: dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#2c3315', 0.1),
      actx: dark ? '#c8f135' : '#4f7a00',
      coral: dark ? '#ff8a65' : '#f0582c'
    }
    const v = {
      '--bg': bg, '--sf': P.sf, '--sf2': P.sf2, '--tx': tx, '--mu': P.mu, '--hair': P.hair,
      '--volt': volt, '--vink': '#151a06', '--ink': ink, '--ink2': dark ? mix(bg, volt, 0.16) : ink, '--actx': P.actx, '--coral': P.coral,
      '--inktx': '#f3f6e8', '--inkmu': 'rgba(243,246,232,.58)', '--inkline': 'rgba(243,246,232,.12)',
      '--vsoft': dark ? mix(bg, volt, 0.2) : mix('#ffffff', '#9bc61a', 0.2),
      '--del': dark ? '#f87171' : '#dc2626',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(30,40,10,.05), 0 10px 28px rgba(30,40,10,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--inkborder': dark ? `1px solid ${mix(bg, volt, 0.22)}` : '1px solid transparent',
      '--toast': dark ? '#262b1c' : '#171a10',
      '--scrim': dark ? 'rgba(0,0,0,.55)' : 'rgba(20,26,8,.34)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const pad2 = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayD = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()) }
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'short', day: 'numeric' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtNarrow = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtDay = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const sum = (a) => a.reduce((s, v) => s + (Number(v) || 0), 0)
  const plural = (n, w) => `${nf.format(n)} ${w}${n === 1 ? '' : 's'}`
  const mmss = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${pad2(s % 60)}` }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    gear: '<path d="M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.5A7.5 7.5 0 0 0 7 6.5l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 3l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 2.6 1.5l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 2.6-1.5l2.4 1 2-3.4z"/>',
    flame: '<path d="M12 3c.5 3-2.5 4.6-2.5 8a2.5 2.5 0 0 0 5 0c0-1-.4-1.8-.9-2.6 2.4 1.2 4.4 3.6 4.4 6.6a6 6 0 0 1-12 0c0-5 4.5-7.6 6-12z"/>',
    play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>',
    bolt: '<path d="M13 2.5L4.5 13.5H11l-1 8 8.5-11H12z"/>',
    flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
    sound: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
    mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20.5h7M10 17h4"/>',
    up: '<path d="M4 17l6-6 4 4 6-7"/><path d="M15 8h5v5"/>'
  }
  const LEVELS = [
    { max: 5, name: 'Starter', range: '0–5' },
    { max: 10, name: 'Base', range: '6–10' },
    { max: 20, name: 'Builder', range: '11–20' },
    { max: 35, name: 'Strong', range: '21–35' },
    { max: 1e9, name: 'Elite', range: '36+' }
  ]
  const PICKS = [3, 8, 15, 28, 42]
  const levelOf = (m) => LEVELS.find((l) => m <= l.max) || LEVELS[4]
  const PLAN_LEN = 18
  // 6 weeks × 3 sessions, 5 sets each; the last set is "at least" (go to failure).
  function planSets(max, pos) {
    const w = Math.floor(pos / 3), d = pos % 3
    const base = Math.max(2, max * 0.55) * (1 + 0.13 * w + 0.05 * d)
    return [1, 1.1, 0.85, 0.85, 1.2].map((m) => Math.max(1, Math.round(base * m)))
  }
  const posLabel = (pos) => `Week ${Math.floor(pos / 3) + 1} · Day ${(pos % 3) + 1}`

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'pu-app'
  app.innerHTML = `
<style>
#root.pu{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.pu>#pu-app{overflow:hidden!important;min-height:0}
#pu-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#pu-app *{box-sizing:border-box}
#pu-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s ease}
#pu-app button:active{transform:scale(.96)}
#pu-app svg{max-height:none!important;max-width:none!important}
#pu-app .ic{width:20px;height:20px;flex:none}
#pu-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#pu-app .card{background:var(--sf);border:var(--border);border-radius:24px;box-shadow:var(--shadow)}
#pu-app .hd{display:flex;align-items:center;gap:10px;padding:4px 2px 0}
#pu-app .hd .t{flex:1;min-width:0}
#pu-app .eyebrow{font-size:13px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--actx);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pu-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:850;letter-spacing:-.03em;white-space:nowrap}
#pu-app .ib{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--mu);flex:none}
#pu-app .streak{display:flex;align-items:center;gap:5px;height:34px;padding:0 12px 0 9px;border-radius:17px;background:var(--vsoft);color:var(--actx);font-weight:800;font-size:14px;white-space:nowrap;flex:none}
#pu-app .streak .ic{width:17px;height:17px}
#pu-app .streak.off{display:none}
#pu-app .banner{display:flex;align-items:center;gap:10px;margin:14px 0 0;padding:10px 10px 10px 14px;border-radius:18px;background:var(--vsoft);font-size:13.5px;font-weight:600;animation:pu-in .4s both}
#pu-app .banner span{flex:1;min-width:0;line-height:1.3}
#pu-app .banner button{height:40px;min-height:40px!important;padding:0 16px;border-radius:20px;background:var(--sf);color:var(--actx);font-weight:750;font-size:13.5px;flex:none}
/* hero slab */
#pu-app .slab{margin-top:14px;padding:18px 18px 16px;border-radius:26px;background:var(--ink);border:var(--inkborder);color:var(--inktx);position:relative;overflow:hidden;box-shadow:${'0 14px 34px rgba(20,26,8,.22)'}}
#pu-app .slab::after{content:"";position:absolute;right:-60px;top:-70px;width:220px;height:220px;border-radius:50%;background:radial-gradient(circle,rgba(200,241,53,.2),rgba(200,241,53,0) 70%);pointer-events:none}
#pu-app .sl-top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
#pu-app .sl-lbl{font-size:12.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--inkmu)}
#pu-app .big{display:flex;align-items:baseline;gap:8px;margin-top:4px;white-space:nowrap}
#pu-app .big b{font-size:72px;line-height:.95;font-weight:850;letter-spacing:-.05em;color:var(--volt)}
#pu-app .big span{font-size:17px;font-weight:700;color:var(--inkmu)}
#pu-app .done-pill{display:none;align-items:center;gap:5px;height:28px;padding:0 11px 0 8px;border-radius:14px;background:var(--volt);color:var(--vink);font-size:12.5px;font-weight:850;white-space:nowrap}
#pu-app .done-pill.on{display:flex;animation:pu-pop .5s}
#pu-app .done-pill .ic{width:15px;height:15px}
#pu-app .segs{display:grid;grid-template-columns:repeat(10,1fr);gap:4px;margin-top:14px}
#pu-app .segs i{height:10px;border-radius:5px;background:var(--inkline);position:relative;overflow:hidden}
#pu-app .segs i u{position:absolute;inset:0;right:auto;background:var(--volt);border-radius:5px;text-decoration:none;transition:width .5s cubic-bezier(.2,.8,.2,1)}
#pu-app .sl-stats{display:grid;grid-template-columns:repeat(3,1fr);margin-top:14px;padding-top:12px;border-top:1px solid var(--inkline)}
#pu-app .sl-stats div{min-width:0}
#pu-app .sl-stats div+div{padding-left:12px;border-left:1px solid var(--inkline)}
#pu-app .sl-stats b{display:block;font-size:20px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#pu-app .sl-stats small{display:block;font-size:11.5px;font-weight:700;color:var(--inkmu);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pu-app .sl-btns{display:grid;grid-template-columns:1fr auto;gap:10px;margin-top:16px}
#pu-app .go{height:56px;border-radius:28px;background:var(--volt);color:var(--vink);font-weight:850;font-size:17px!important;display:flex;align-items:center;justify-content:center;gap:9px;padding:0 14px;overflow:hidden;box-shadow:0 8px 22px rgba(184,230,42,.28)}
#pu-app .go span{overflow:hidden;text-overflow:ellipsis;display:flex;flex-direction:column;align-items:flex-start;line-height:1.1;min-width:0}
#pu-app .go span small{font-size:11px;font-weight:850;letter-spacing:.08em;text-transform:uppercase;opacity:.62}
#pu-app .go .ic{width:18px;height:18px}
#pu-app .quick{height:56px;border-radius:28px;padding:0 16px;background:rgba(243,246,232,.1);color:var(--inktx);font-weight:800;font-size:15px!important;display:flex;align-items:center;gap:7px}
#pu-app .quick .ic{width:18px;height:18px;color:var(--volt)}
/* sections */
#pu-app .sec{display:flex;align-items:baseline;justify-content:space-between;margin:24px 4px 10px;gap:10px}
#pu-app .sec h2{margin:0;font-size:19px;font-weight:800;letter-spacing:-.01em;white-space:nowrap}
#pu-app .sec span{font-size:13.5px;color:var(--mu);font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* plan staircase */
#pu-app .plan{padding:16px 16px 14px}
#pu-app .lvl{display:flex;align-items:center;gap:12px}
#pu-app .lvl .badge{width:46px;height:46px;border-radius:15px;background:var(--ink2);color:var(--volt);display:grid;place-items:center;flex:none;font-weight:850;font-size:18px;border:var(--inkborder)}
#pu-app .lvl .tx{flex:1;min-width:0}
#pu-app .lvl .tx b{display:block;font-size:16.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pu-app .lvl .tx small{display:block;font-size:13px;color:var(--mu);font-weight:650;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pu-app .lvl .pct{font-size:22px;font-weight:850;letter-spacing:-.02em;color:var(--actx);white-space:nowrap}
#pu-app .stairs{display:grid;grid-template-columns:repeat(6,1fr) .8fr;gap:6px;align-items:end;margin:18px 0 0;position:relative}
#pu-app .stairs::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;border-radius:1px;background:var(--hair)}
#pu-app .wk{display:flex;flex-direction:column-reverse;gap:4px;min-width:0;padding-bottom:var(--lift);position:relative}
#pu-app .wk::before{content:"";position:absolute;left:2px;right:2px;bottom:0;height:calc(var(--lift) - 4px);border-radius:6px 6px 0 0;background:repeating-linear-gradient(135deg,var(--hair) 0 2px,transparent 2px 7px);opacity:.8}
#pu-app .wk i{display:block;height:var(--h);border-radius:7px;background:var(--sf2);position:relative}
#pu-app .anim .wk i{animation:pu-rise .5s both}
#pu-app .wk i.d{background:var(--volt)}
#pu-app .wk i.c{background:transparent;box-shadow:inset 0 0 0 2.5px var(--actx);animation:pu-glow 1.6s ease-in-out 3}
#pu-app .anim .wk i.c{animation:pu-rise .5s both,pu-glow 1.6s ease-in-out 3}
#pu-app .wk i.c::after{content:"";position:absolute;inset:4px;border-radius:4px;background:var(--vsoft)}
#pu-app .wk.fin{align-items:stretch}
#pu-app .wk.fin i{display:grid;place-items:center;color:var(--mu)}
#pu-app .wk.fin i .ic{width:16px;height:16px}
#pu-app .wk.fin i.d{color:var(--vink)}
#pu-app .wk.fin i.c{color:var(--actx)}
#pu-app .wkl{display:grid;grid-template-columns:repeat(6,1fr) .8fr;gap:6px;margin-top:6px;font-size:11.5px;font-weight:750;color:var(--mu);text-align:center}
#pu-app .wkl .on{color:var(--tx)}
#pu-app .next{margin-top:14px;padding:12px 12px 12px 14px;border-radius:18px;background:var(--sf2)}
#pu-app .next .nh{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 8px;font-size:13px;font-weight:700;color:var(--mu)}
#pu-app .next .nh b{color:var(--tx);white-space:nowrap}
#pu-app .chips{display:flex;gap:6px;margin-top:9px;flex-wrap:wrap}
#pu-app .chip{height:34px;min-width:44px;padding:0 10px;border-radius:12px;background:var(--sf);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:15px;white-space:nowrap}
#pu-app .chip.max{background:var(--ink2);color:var(--volt)}
#pu-app .plinks{display:flex;gap:8px;margin-top:12px}
#pu-app .plinks button{height:40px;padding:0 14px;border-radius:20px;background:var(--sf2);color:var(--actx);font-weight:750;font-size:13.5px!important}
/* onboarding */
#pu-app .onb{padding:18px 16px 16px}
#pu-app .onb h3{margin:0;font-size:19px;font-weight:850;letter-spacing:-.01em}
#pu-app .onb p{margin:5px 0 0;text-wrap:pretty;color:var(--mu);font-size:14px;font-weight:550;line-height:1.4}
#pu-app .picks{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-top:14px}
#pu-app .picks button{height:66px;border-radius:16px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;line-height:1}
#pu-app .picks b{font-size:15.5px;font-weight:850}
#pu-app .picks small{font-size:10.5px;font-weight:700;color:var(--mu)}
#pu-app .onb .or{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
#pu-app .onb .or button{height:48px;border-radius:24px;font-weight:800;font-size:14.5px!important;display:flex;align-items:center;justify-content:center;gap:7px}
#pu-app .onb .or .a{background:var(--ink2);color:var(--volt)}
#pu-app .onb .or .b{background:var(--sf2);color:var(--actx)}
#pu-app .onb .or .ic{width:17px;height:17px}
/* history */
#pu-app .hist{padding:16px 14px 14px}
#pu-app .bars{position:relative;display:grid;grid-template-columns:repeat(14,1fr);gap:4px;height:140px;padding-top:8px}
#pu-app .goalln{position:absolute;left:-2px;right:-2px;height:0;border-top:2px dashed var(--hair);pointer-events:none;z-index:0}
#pu-app .goalln span{position:absolute;right:0;top:-18px;font-size:10.5px;font-weight:750;color:var(--mu)}
#pu-app .bd{position:relative;z-index:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:5px;min-width:0;height:100%;padding:0}
#pu-app .bd .col{width:100%;flex:1 1 auto;display:flex;align-items:flex-end;justify-content:center}
#pu-app .bd .col i{display:block;width:100%;max-width:20px;border-radius:7px 7px 5px 5px;background:var(--sf2);transition:height .6s cubic-bezier(.2,.8,.2,1);min-height:4px}
#pu-app .bd.has .col i{background:${'var(--volt)'};opacity:.55}
#pu-app .bd.met .col i{opacity:1}
#pu-app .bd .w{font-size:11px;font-weight:750;color:var(--mu);width:20px;height:20px;line-height:20px;border-radius:10px;text-align:center}
#pu-app .bd.today .w{background:var(--ink2);color:var(--volt)}
#pu-app .bd.sel .col i{box-shadow:0 0 0 2px var(--sf),0 0 0 4px var(--actx)}
#pu-app .dayinfo{margin-top:12px;padding:10px 12px;border-radius:14px;background:var(--sf2);font-size:13.5px;font-weight:650;color:var(--mu);text-align:center;min-height:40px}
#pu-app .dayinfo b{color:var(--tx)}
#pu-app .tiles{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
#pu-app .tile{padding:12px 14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0}
#pu-app .tile small{display:block;font-size:12px;font-weight:750;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pu-app .tile b{display:block;font-size:26px;font-weight:850;letter-spacing:-.03em;margin-top:2px;white-space:nowrap}
#pu-app .tile em{font-style:normal;display:block;font-size:12px;font-weight:700;color:var(--actx);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pu-app .tile em.mu{color:var(--mu)}
/* log */
#pu-app .log{padding:4px 14px}
#pu-app .row{display:flex;align-items:center;gap:12px;min-height:60px}
#pu-app .anim .row{animation:pu-in .35s both}
#pu-app .row+.row{border-top:1px solid var(--hair)}
#pu-app .row .bub{width:38px;height:38px;border-radius:13px;display:grid;place-items:center;background:var(--sf2);color:var(--actx);flex:none}
#pu-app .row .bub.p{background:var(--ink2);color:var(--volt)}
#pu-app .row .bub.t{background:var(--coral);color:#fff}
#pu-app .row .bub .ic{width:18px;height:18px}
#pu-app .row .tx{flex:1;min-width:0}
#pu-app .row .tx b{display:flex;align-items:center;min-width:0;font-size:15px;font-weight:750;white-space:nowrap}
#pu-app .row .tx b .tt{min-width:0;overflow:hidden;text-overflow:ellipsis}
#pu-app .row .tx small{display:block;font-size:12.5px;color:var(--mu);font-weight:600;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pu-app .row .n{font-size:19px;font-weight:850;letter-spacing:-.02em;white-space:nowrap}
#pu-app .row .rm{width:40px;height:44px;display:grid;place-items:center;color:var(--mu);flex:none;margin-right:-8px}
#pu-app .row .rm .ic{width:16px;height:16px}
#pu-app .tag{flex:none;font-size:10.5px;font-weight:800;color:var(--actx);background:var(--vsoft);border-radius:7px;padding:2px 6px;margin-left:6px;line-height:1.35}
#pu-app .more{width:100%;height:46px;border-top:1px solid var(--hair);color:var(--actx);font-weight:750;font-size:14px}
#pu-app .none{padding:22px 8px;color:var(--mu);font-size:14px;font-weight:600;text-align:center}
#pu-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:pu-sh 1.3s linear infinite;border-radius:14px}
#pu-app .err{margin:40px 8px;padding:26px 20px;text-align:center}
#pu-app .err b{display:block;font-size:18px;font-weight:800;margin:10px 0 6px}
#pu-app .err p{margin:0 0 16px;color:var(--mu);font-size:14px}
#pu-app .err button{height:48px;padding:0 26px;border-radius:24px;background:var(--ink2);color:var(--volt);font-weight:800}
#pu-app .err .ic{width:34px;height:34px;color:var(--actx)}
/* workout screen */
#pu-app .wo{position:absolute;inset:0;z-index:20;display:none;flex-direction:column;background:var(--bg);max-width:none!important;max-height:none!important;overflow:hidden;padding:12px 16px max(18px,env(safe-area-inset-bottom))}
#pu-app .wo.show{display:flex;animation:pu-up .32s cubic-bezier(.2,.8,.2,1)}
#pu-app .wtop{display:flex;align-items:center;gap:10px;flex:none}
#pu-app .wtop .wt{flex:1;min-width:0;text-align:center;line-height:1.15}
#pu-app .wtop .wt small{display:block;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--actx);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pu-app .wtop .wt b{display:block;font-size:18px;font-weight:850;white-space:nowrap}
#pu-app .strip{display:flex;justify-content:center;gap:6px;margin-top:14px;flex:none;flex-wrap:nowrap}
#pu-app .strip .chip{background:var(--sf);border:var(--border);color:var(--mu);height:36px;min-width:46px;transition:background .25s,color .25s}
#pu-app .strip .chip.d{background:var(--vsoft);color:var(--actx)}
#pu-app .strip .chip.d.short{color:var(--coral)}
#pu-app .strip .chip.c{background:var(--ink);color:var(--volt);transform:scale(1.08)}
#pu-app .stage{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;position:relative}
#pu-app .pad{position:relative;width:var(--ps);height:var(--ps);border-radius:50%;flex:none;background:var(--ink);border:var(--inkborder);color:var(--inktx);touch-action:none;box-shadow:0 18px 50px rgba(20,26,8,.28),inset 0 0 0 1px rgba(255,255,255,.04);transition:transform .09s ease;max-width:none!important}
#pu-app .pad:active{transform:scale(.975)}
#pu-app .pad.hit{animation:pu-hit .22s ease-out}
#pu-app .pad svg.ring{position:absolute;inset:-12px;width:calc(100% + 24px);height:calc(100% + 24px);overflow:visible;pointer-events:none}
#pu-app .pad .arc{transition:stroke-dashoffset .3s cubic-bezier(.2,.8,.2,1)}
#pu-app .pad .lab{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;line-height:1}
#pu-app .pad .cnt{font-size:calc(var(--ps) * .38);font-weight:850;letter-spacing:-.05em;color:var(--volt)}
#pu-app .pad .cnt.bump{animation:pu-bump .25s ease-out}
#pu-app .pad .of{margin-top:6px;font-size:16px;font-weight:750;color:var(--inkmu)}
#pu-app .pad .of b{color:var(--inktx)}
#pu-app .pad .ripple{position:absolute;inset:0;border-radius:50%;border:3px solid var(--volt);opacity:0;pointer-events:none;animation:pu-ripple .6s ease-out}
#pu-app .pad.rest{background:var(--sf);border:var(--border);color:var(--tx);box-shadow:var(--shadow);touch-action:manipulation}
#pu-app .pad.rest .cnt{color:var(--tx);font-size:calc(var(--ps) * .27)}
#pu-app .pad.rest .of{color:var(--mu)}
#pu-app .pad.rest .of b{color:var(--tx)}
#pu-app .pad.rest .kick{margin-bottom:8px;font-size:12.5px;font-weight:850;letter-spacing:.1em;text-transform:uppercase;color:var(--actx)}
#pu-app .whint{margin-top:22px;min-height:40px;text-wrap:balance;text-align:center;font-size:14px;font-weight:650;color:var(--mu);line-height:1.4;padding:0 10px}
#pu-app .whint b{color:var(--tx)}
#pu-app .auto{display:none;margin:22px auto 0;width:220px;max-width:100%!important;text-align:center;font-size:13.5px;font-weight:750;color:var(--actx)}
#pu-app .auto.on{display:block}
#pu-app .auto i{display:block;height:5px;margin-top:8px;border-radius:3px;background:var(--sf2);overflow:hidden}
#pu-app .auto i u{display:block;height:100%;width:100%;background:var(--actx);transform-origin:left;animation:pu-drain 3s linear forwards}
#pu-app .wbot{display:grid;grid-template-columns:auto 1fr;gap:10px;flex:none;margin-top:12px}
#pu-app .wbot .sec2{height:58px;min-width:76px;padding:0 18px;border-radius:29px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx);font-weight:800;font-size:16px!important;display:flex;align-items:center;justify-content:center;gap:6px}
#pu-app .wbot .sec2 .ic{width:18px;height:18px}
#pu-app .wbot .pri{height:58px;border-radius:29px;background:var(--ink);color:var(--volt);font-weight:850;font-size:17px!important;display:flex;align-items:center;justify-content:center;gap:8px;border:var(--inkborder);transition:transform .14s ease,background .3s,color .3s}
#pu-app .wbot .pri.hot{background:var(--volt);color:var(--vink);border-color:transparent}
#pu-app .wbot .pri .ic{width:19px;height:19px}
#pu-app .wbot .pri[disabled]{opacity:.4}
#pu-app .sum{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:10px 0}
#pu-app .sum .medal{width:84px;height:84px;border-radius:28px;background:var(--ink);color:var(--volt);display:grid;place-items:center;animation:pu-pop .6s both;border:var(--inkborder)}
#pu-app .sum .medal .ic{width:40px;height:40px}
#pu-app .sum h3{margin:18px 0 0;font-size:15px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--actx)}
#pu-app .sum .tot{font-size:84px;font-weight:850;letter-spacing:-.05em;line-height:1;margin-top:4px}
#pu-app .sum .tot small{display:block;font-size:16px;font-weight:700;letter-spacing:0;color:var(--mu);margin-top:4px}
#pu-app .sum .chips{justify-content:center;margin-top:16px}
#pu-app .sum .chips .chip{background:var(--sf);border:var(--border)}
#pu-app .sum .chips .chip.short{color:var(--coral)}
#pu-app .sum p{margin:16px 0 0;font-size:15px;font-weight:650;color:var(--mu);line-height:1.45;max-width:300px}
#pu-app .sum p b{color:var(--tx)}
#pu-app .wconf{position:absolute;inset:0;z-index:5;display:none;align-items:flex-end;background:var(--scrim)}
#pu-app .wconf.on{display:flex}
#pu-app .wconf .box{width:100%;margin:0 0 0;padding:20px 18px max(18px,env(safe-area-inset-bottom));border-radius:26px 26px 0 0;background:var(--sf);animation:pu-up .3s cubic-bezier(.2,.8,.2,1)}
#pu-app .wconf b{display:block;font-size:20px;font-weight:850}
#pu-app .wconf p{margin:6px 0 16px;color:var(--mu);font-size:14.5px;font-weight:600}
#pu-app .wconf .acts{display:grid;gap:8px}
#pu-app .wconf .acts button{height:52px;border-radius:26px;font-weight:800;font-size:16px!important}
#pu-app .wconf .a1{background:var(--ink2);color:var(--volt)}
#pu-app .wconf .a2{background:var(--sf2);color:var(--del)}
#pu-app .wconf .a3{background:transparent;color:var(--mu)}
/* sheet */
#pu-app .layer{position:absolute;inset:0;z-index:30;display:none;max-width:none!important;max-height:none!important;overflow:hidden}
#pu-app .layer.show{display:block}
#pu-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#pu-app .layer.open .scrim{opacity:1}
#pu-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#pu-app .layer.open .panel{transform:translateY(0)}
#pu-app .panel.drag{transition:none}
#pu-app .grab{height:26px;display:grid;place-items:center;touch-action:none;flex:none}
#pu-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#pu-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain}
#pu-app .shd{display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;touch-action:none}
#pu-app .shd b{font-size:20px;font-weight:850}
#pu-app .lbl{margin:18px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#pu-app .stepper{display:flex;align-items:center;gap:10px;padding:8px;border-radius:20px;background:var(--sf2)}
#pu-app .stepper button{width:48px;height:48px;border-radius:24px;background:var(--sf);color:var(--actx);display:grid;place-items:center;box-shadow:0 1px 3px rgba(0,0,0,.08)}
#pu-app .stepper button[disabled]{opacity:.35}
#pu-app .stepper .v{flex:1;text-align:center;line-height:1.1}
#pu-app .stepper .v b{display:block;font-size:26px;font-weight:850;letter-spacing:-.02em}
#pu-app .stepper .v small{font-size:13px;color:var(--mu);font-weight:650}
#pu-app .segc{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:6px;padding:4px;border-radius:16px;background:var(--sf2)}
#pu-app .segc button{height:42px;border-radius:12px;font-size:14px!important;font-weight:750;color:var(--mu)}
#pu-app .segc button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#pu-app .tog{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:52px;width:100%;padding:0 4px;font-size:15.5px!important;font-weight:700;text-align:left}
#pu-app .tog+.tog{border-top:1px solid var(--hair)}
#pu-app .tog i{width:50px;height:30px;border-radius:15px;background:var(--sf2);position:relative;flex:none;transition:background .2s}
#pu-app .tog i::after{content:"";position:absolute;left:3px;top:3px;width:24px;height:24px;border-radius:12px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .2s}
#pu-app .tog.on i{background:var(--actx)}
#pu-app .tog.on i::after{transform:translateX(20px)}
#pu-app .sact{display:flex;gap:10px;margin-top:22px}
#pu-app .sact .del{height:50px;padding:0 16px;border-radius:25px;color:var(--del);background:${'rgba(220,38,38,.1)'};font-weight:750;font-size:14.5px!important}
#pu-app .sact .save{flex:1;height:50px;border-radius:25px;background:var(--ink2);color:var(--volt);font-weight:850;font-size:16px!important}
#pu-app .sinfo{margin-top:12px;font-size:12.5px;color:var(--mu);text-align:center;line-height:1.4}
/* toast + fx */
#pu-app .toast{position:absolute;left:50%;bottom:max(24px,env(safe-area-inset-bottom));z-index:40;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:var(--toast);color:#fff;border:var(--border);font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#pu-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#pu-app .toast.nobtn{padding-right:16px}
#pu-app .toast.nobtn button{display:none}
#pu-app .toast span{overflow:hidden;text-overflow:ellipsis}
#pu-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#d4f75a;font-weight:750}
#pu-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:45}
/* compact card */
#pu-app.compact .scroll{padding:10px;overflow:hidden;display:flex;flex-direction:column}
#pu-app.compact .hd,#pu-app.compact .banner,#pu-app.compact .after{display:none}
#pu-app.compact .slab{margin:0;flex:1 1 auto;padding:14px 16px 14px;display:flex;flex-direction:column;justify-content:space-between}
#pu-app.compact .big b{font-size:56px}
#pu-app.compact .sl-stats{margin-top:10px;padding-top:9px}
#pu-app.compact .sl-stats b{font-size:17px}
#pu-app.compact .segs{margin-top:10px}
#pu-app.compact .sl-btns{margin-top:12px}
#pu-app.compact .go,#pu-app.compact .quick{height:48px}
#pu-app.compact .sl-btns{grid-template-columns:1fr 1fr}
#pu-app.compact .quick{justify-content:center}
#pu-app.compact .wo{padding:8px 10px 10px}
#pu-app.compact .strip,#pu-app.compact .whint,#pu-app.compact .wtop .wt small{display:none}
#pu-app.compact .wbot .sec2,#pu-app.compact .wbot .pri{height:46px}
#pu-app.compact .auto{margin-top:8px}
@keyframes pu-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes pu-up{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}
@keyframes pu-pop{0%{transform:scale(.6);opacity:0}60%{transform:scale(1.08);opacity:1}100%{transform:scale(1)}}
@keyframes pu-rise{from{transform:scaleY(.2);opacity:0;transform-origin:bottom}to{transform:none;opacity:1}}
@keyframes pu-glow{0%,100%{box-shadow:inset 0 0 0 2.5px var(--actx)}50%{box-shadow:inset 0 0 0 2.5px var(--actx),0 0 0 4px var(--vsoft)}}
@keyframes pu-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes pu-hit{0%{transform:scale(.955)}100%{transform:scale(1)}}
@keyframes pu-bump{0%{transform:scale(1.14)}100%{transform:scale(1)}}
@keyframes pu-ripple{from{opacity:.75;transform:scale(1)}to{opacity:0;transform:scale(1.22)}}
@keyframes pu-drain{from{transform:scaleX(1)}to{transform:scaleX(0)}}
@media (prefers-reduced-motion:reduce){#pu-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="wo" role="dialog" aria-modal="true" aria-label="Workout"></div>
<canvas class="fx" aria-hidden="true"></canvas>
<div class="layer" role="dialog" aria-modal="true" aria-label="Push-up settings"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const wo = app.querySelector('.wo')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const toastEl = app.querySelector('.toast')
  const fx = app.querySelector('canvas.fx')

  // skeleton before the first await
  scroller.innerHTML = `<div class="sk" style="height:58px;margin-top:4px;width:60%"></div><div class="sk" style="height:300px;margin-top:16px;border-radius:26px"></div><div class="sk" style="height:220px;margin-top:24px;border-radius:24px"></div>`

  let compact = false
  const isCompact = () => app.clientHeight > 0 && app.clientHeight < 560
  const sizeCheck = () => {
    const c = isCompact()
    if (c !== compact) { compact = c; app.classList.toggle('compact', c); if (loaded) { renderAll(false); if (live) renderWo() } }
    else if (live && loaded) sizePad()
  }

  // ───────────────────────── data ─────────────────────────
  const sessions = new Map()
  let plan = null
  let settings = { goal: 50, rest: 60, sound: true, vib: true }
  let meta = { seeded: false }
  let loaded = false
  let todayKey = keyOf(todayD())
  const st = ctx.state || {}
  let selDay = typeof st.sel === 'string' ? st.sel : null
  let showAll = false
  let live = st.live && typeof st.live === 'object' && Array.isArray(st.live.sets) ? st.live : null
  const saveState = () => { try { ctx.setState?.({ sel: selDay, live }) } catch {} }

  const put = (k, v) => Promise.resolve().then(() => ctx.store.put(k, v)).catch(() => toast('Couldn’t save — check your connection', null))
  const del = (k) => Promise.resolve().then(() => ctx.store.delete(k)).catch(() => {})

  function exampleSet() {
    const T = todayD(), out = []
    const at = (dOff, h, m = 0) => { const d = addDays(T, dOff); d.setHours(h, m, 0, 0); return d.getTime() }
    const mk = (t, kind, sets, extra = {}) => ({ id: 'ex' + uid(), t, kind, sets, sample: true, ...extra })
    out.push(mk(at(-13, 7, 40), 'test', [16]))
    const days = [-12, -10, -8, -5]
    days.forEach((d, i) => { const tg = planSets(16, i); out.push(mk(at(d, 7, 15 + i * 4), 'plan', tg.map((v, j) => (j === 4 ? v + (i % 2) + 1 : v)), { pos: i, targets: tg })) })
    ;[[-11, [14, 10]], [-9, [12]], [-7, [15, 12, 10]], [-6, [18]], [-4, [13, 12]], [-3, [20, 14]], [-2, [12, 12, 10]], [-1, [17, 15]], [0, [18, 14]]].forEach(([d, s], i) => out.push(mk(at(d, d === 0 ? 8 : 12 + (i % 6), 10), 'free', s)))
    return { sessions: out, plan: { max: 16, pos: 4, start: at(-13, 7, 40), sample: true } }
  }
  async function load() {
    const rows = await ctx.store.list()
    sessions.clear(); plan = null
    for (const r of rows || []) {
      const k = String(r.key || ''), v = r.value
      if (!v || typeof v !== 'object') continue
      if (k.startsWith('s:') && Array.isArray(v.sets)) sessions.set(k.slice(2), { ...v, id: k.slice(2), sets: v.sets.map((n) => Math.max(0, Math.round(Number(n) || 0))) })
      else if (k === 'plan' && Number(v.max) >= 0) plan = { max: Math.round(v.max), pos: clamp(Math.round(v.pos || 0), 0, PLAN_LEN), start: v.start || Date.now(), sample: !!v.sample }
      else if (k === 'settings') settings = { ...settings, ...v, goal: clamp(Math.round(v.goal || 50), 10, 500), rest: clamp(Math.round(v.rest || 60), 15, 300) }
      else if (k === 'meta') meta = { ...meta, ...v }
    }
    if (!meta.seeded && !sessions.size && !plan) await addExamples()
  }
  async function addExamples() {
    const ex = exampleSet()
    ex.sessions.forEach((s) => sessions.set(s.id, s))
    if (!plan) plan = ex.plan
    meta.seeded = true
    await Promise.all([...ex.sessions.map((s) => put('s:' + s.id, s)), plan.sample ? put('plan', plan) : null, put('meta', meta)])
  }
  const hasSamples = () => [...sessions.values()].some((s) => s.sample) || !!plan?.sample
  async function clearExamples() {
    const gone = [...sessions.values()].filter((s) => s.sample)
    gone.forEach((s) => sessions.delete(s.id))
    const hadPlan = plan?.sample
    if (hadPlan) plan = null
    renderAll(true)
    await Promise.all([...gone.map((s) => del('s:' + s.id)), hadPlan ? del('plan') : null])
    toast('Examples cleared — your log is empty', null)
  }

  // ───────────────────────── derived ─────────────────────────
  const sessDay = (s) => keyOf(new Date(s.t))
  const liveSets = () => (live && live.phase !== 'done' ? live.sets : [])
  const sorted = () => [...sessions.values()].sort((a, b) => b.t - a.t)
  function dayTotals() {
    const m = new Map()
    for (const s of sessions.values()) { const k = sessDay(s); m.set(k, (m.get(k) || 0) + sum(s.sets)) }
    if (liveSets().length) m.set(todayKey, (m.get(todayKey) || 0) + sum(liveSets()))
    return m
  }
  function streak(tot) {
    let d = todayD(), n = 0
    if (!(tot.get(keyOf(d)) > 0)) d = addDays(d, -1)
    while (tot.get(keyOf(d)) > 0) { n++; d = addDays(d, -1) }
    return n
  }
  function stats() {
    const all = [...sessions.values()]
    const tot = dayTotals()
    const today = tot.get(todayKey) || 0
    const todaySets = all.filter((s) => sessDay(s) === todayKey).reduce((a, s) => a + s.sets.filter((n) => n > 0).length, 0) + liveSets().length
    const bestSetToday = Math.max(0, ...all.filter((s) => sessDay(s) === todayKey).flatMap((s) => s.sets), ...liveSets())
    let week = 0; for (let i = 0; i < 7; i++) week += tot.get(keyOf(addDays(todayD(), -i))) || 0
    const life = sum(all.map((s) => sum(s.sets)))
    const bestSet = Math.max(0, ...all.flatMap((s) => s.sets))
    const bestDay = Math.max(0, ...tot.values())
    const tests = all.filter((s) => s.kind === 'test').sort((a, b) => a.t - b.t)
    return { tot, today, todaySets, bestSetToday, week, life, bestSet, bestDay, tests, streak: streak(tot) }
  }

  // ───────────────────────── fx loop (number tween + confetti) ─────────────────────────
  const fxTasks = new Set()
  let raf = 0
  function loop(now) {
    for (const t of [...fxTasks]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { fxTasks.delete(t); try { t.end?.() } catch {} }
    }
    raf = fxTasks.size && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && fxTasks.size && !ctx.paused) raf = requestAnimationFrame(loop) }
  const stopFx = () => { cancelAnimationFrame(raf); raf = 0; for (const t of fxTasks) { try { t.end?.() } catch {} } fxTasks.clear() }
  cleanups.push(stopFx)

  let shown = null
  function tweenNum(el, to) {
    if (!el) return
    const from = shown == null || reduced ? to : shown
    shown = to
    if (from === to) { el.textContent = nf.format(to); return }
    const t0 = performance.now(), dur = 700
    el.textContent = nf.format(from)
    const task = {
      step(now) { const p = clamp((now - t0) / dur, 0, 1), e = 1 - Math.pow(1 - p, 3); el.textContent = nf.format(Math.round(from + (to - from) * e)); return p < 1 },
      end() { el.textContent = nf.format(to) }
    }
    for (const t of fxTasks) if (t.num) fxTasks.delete(t)
    task.num = true; fxTasks.add(task); kick()
  }
  function confetti(big = false) {
    if (reduced) return
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fx.width = W * dpr; fx.height = H * dpr
    const g = fx.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const cols = [dark ? '#c8f135' : '#a6d81c', dark ? '#8fb01f' : '#171a10', '#ff8a65', '#f3f6e8', '#5eead4']
    const parts = Array.from({ length: big ? 140 : 70 }, () => ({
      x: W / 2 + (Math.random() - 0.5) * 80, y: H * 0.42, vx: (Math.random() - 0.5) * 11, vy: -Math.random() * 13 - 4,
      r: 4 + Math.random() * 5, a: Math.random() * 6, va: (Math.random() - 0.5) * 0.4, c: cols[(Math.random() * cols.length) | 0], s: Math.random() < 0.5
    }))
    const t0 = performance.now()
    for (const t of fxTasks) if (t.conf) fxTasks.delete(t)
    const task = {
      conf: true,
      step(now) {
        g.clearRect(0, 0, W, H)
        for (const p of parts) {
          p.vy += 0.38; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.a += p.va
          g.save(); g.translate(p.x, p.y); g.rotate(p.a); g.fillStyle = p.c
          if (p.s) g.fillRect(-p.r, -p.r * 0.45, p.r * 2, p.r * 0.9); else { g.beginPath(); g.arc(0, 0, p.r * 0.6, 0, 7); g.fill() }
          g.restore()
        }
        return now - t0 < 2600
      },
      end() { g.clearRect(0, 0, W, H) }
    }
    fxTasks.add(task); kick()
  }

  // ───────────────────────── sound + haptics ─────────────────────────
  let actx = null
  function tone(freq, dur = 0.06, vol = 0.12, when = 0, type = 'sine') {
    if (!settings.sound) return
    try {
      if (!actx) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; actx = new AC() }
      if (actx.state === 'suspended') actx.resume().catch(() => {})
      const t = actx.currentTime + when, o = actx.createOscillator(), g = actx.createGain()
      o.type = type; o.frequency.setValueAtTime(freq, t)
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
      o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + dur + 0.02)
    } catch {}
  }
  cleanups.push(() => { try { actx?.close() } catch {} })
  const buzz = (p) => { if (!settings.vib) return; try { navigator.vibrate?.(p) } catch {} }
  let wake = null
  async function wakeOn() { try { if (!wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener?.('release', () => { wake = null }) } } catch { wake = null } }
  const wakeOff = () => { try { wake?.release() } catch {} wake = null }
  cleanups.push(wakeOff)

  // ───────────────────────── home screen ─────────────────────────
  function heroHtml(S) {
    const goal = settings.goal, pct = clamp(S.today / goal, 0, 1)
    const segs = Array.from({ length: 10 }, (_, i) => `<i><u style="width:${clamp(pct * 10 - i, 0, 1) * 100}%"></u></i>`).join('')
    const doneToday = plan && [...sessions.values()].some((s) => s.kind === 'plan' && sessDay(s) === todayKey)
    const next = plan ? (plan.pos >= PLAN_LEN ? { k: 'Plan done', label: 'Final test', act: 'test' } : { k: `W${Math.floor(plan.pos / 3) + 1} · Day ${(plan.pos % 3) + 1}`, label: doneToday ? 'Start early' : 'Start', act: 'start' }) : { k: 'Max test', label: 'Find level', act: 'test' }
    return `<div class="slab">
<div class="sl-top"><div class="sl-lbl">Today</div><div class="done-pill ${S.today >= goal ? 'on' : ''}">${ic(I.check)}Goal hit</div></div>
<div class="big"><b data-n>${nf.format(shown ?? S.today)}</b><span>/ ${nf.format(goal)} reps</span></div>
<div class="segs" aria-label="${Math.round(pct * 100)}% of daily goal">${segs}</div>
<div class="sl-stats"><div><b>${S.todaySets}</b><small>Sets today</small></div><div><b>${nf.format(S.bestSetToday)}</b><small>Best set</small></div><div><b>${nf.format(S.week)}</b><small>Last 7 days</small></div></div>
<div class="sl-btns"><button class="go" data-act="${next.act}">${ic(I.play)}<span><small>${esc(next.k)}</small>${esc(next.label)}</span></button><button class="quick" data-act="free" aria-label="Quick set">${ic(I.plus)}<span class="ql">Quick set</span></button></div>
</div>`
  }
  function planHtml() {
    if (!plan) {
      return `<div class="sec after"><h2>Your plan</h2><span>6 weeks · 18 workouts</span></div>
<div class="card onb after"><h3>How many push-ups in a row?</h3><p>Pick your level and get a 6‑week plan of 5‑set workouts that climbs a little every session.</p>
<div class="picks">${LEVELS.map((l, i) => `<button data-act="pick" data-v="${PICKS[i]}"><b>${l.range}</b><small>${l.name}</small></button>`).join('')}</div>
<div class="or"><button class="a" data-act="test">${ic(I.bolt)}Max test</button><button class="b" data-act="example">Try an example</button></div></div>`
    }
    const L = levelOf(plan.max), pos = plan.pos
    const pct = Math.round((Math.min(pos, PLAN_LEN) / PLAN_LEN) * 100)
    const cols = Array.from({ length: 6 }, (_, w) => {
      const cells = Array.from({ length: 3 }, (_, d) => {
        const p = w * 3 + d
        return `<i class="${p < pos ? 'd' : p === pos ? 'c' : ''}" style="--h:20px;animation-delay:${(p * 22)}ms"></i>`
      }).join('')
      return `<div class="wk" style="--lift:${w * 11}px">${cells}</div>`
    }).join('')
    const fin = `<div class="wk fin" style="--lift:66px"><i class="${pos >= PLAN_LEN ? 'c' : ''}" style="--h:68px;animation-delay:${18 * 22}ms">${ic(I.flag)}</i></div>`
    const curW = Math.floor(Math.min(pos, PLAN_LEN - 1) / 3)
    const labels = Array.from({ length: 6 }, (_, w) => `<span class="${w === curW && pos < PLAN_LEN ? 'on' : ''}">W${w + 1}</span>`).join('') + `<span class="${pos >= PLAN_LEN ? 'on' : ''}">Test</span>`
    let next = ''
    if (pos < PLAN_LEN) {
      const t = planSets(plan.max, pos)
      next = `<div class="next"><div class="nh"><span>Next · <b>${posLabel(pos)}</b></span><span>${sum(t)}+ reps · ${settings.rest}s rest</span></div><div class="chips">${t.map((v, i) => `<span class="chip ${i === 4 ? 'max' : ''}">${v}${i === 4 ? '+' : ''}</span>`).join('')}</div></div>`
    } else {
      next = `<div class="next"><div class="nh"><span><b>Plan complete</b> — all 18 workouts done</span></div><div class="nh" style="margin-top:6px"><span>Take the final test to see how far you’ve come and start the next plan.</span></div></div>`
    }
    return `<div class="sec after"><h2>Your plan</h2><span>Since ${fmtDay.format(new Date(plan.start))}</span></div>
<div class="card plan after">
<div class="lvl"><div class="badge">${L.name[0]}</div><div class="tx"><b>${L.name} · max ${plan.max}</b><small>${Math.min(pos, PLAN_LEN)} of ${PLAN_LEN} workouts done</small></div><div class="pct">${pct}%</div></div>
<div class="stairs">${cols}${fin}</div><div class="wkl">${labels}</div>
${next}
<div class="plinks"><button data-act="test">Retake max test</button>${pos > 0 && pos < PLAN_LEN ? '<button data-act="back">Repeat last day</button>' : ''}</div>
</div>`
  }
  function histHtml(S) {
    const T = todayD(), goal = settings.goal
    const days = Array.from({ length: 14 }, (_, i) => addDays(T, i - 13))
    const vals = days.map((d) => S.tot.get(keyOf(d)) || 0)
    const top = Math.max(goal * 1.15, ...vals, 10)
    const sel = selDay && days.some((d) => keyOf(d) === selDay) ? selDay : null
    const bars = days.map((d, i) => {
      const k = keyOf(d), v = vals[i]
      return `<button class="bd ${v ? 'has' : ''} ${v >= goal ? 'met' : ''} ${k === todayKey ? 'today' : ''} ${k === sel ? 'sel' : ''}" data-act="day" data-k="${k}" aria-label="${fmtMed.format(d)}: ${v} reps"><span class="col"><i style="height:${v ? Math.max(6, (v / top) * 100) : 4}%"></i></span><span class="w">${fmtNarrow.format(d)}</span></button>`
    }).join('')
    const gy = (1 - goal / top) * 100
    let info
    if (sel) {
      const v = S.tot.get(sel) || 0, d = days.find((x) => keyOf(x) === sel)
      const n = [...sessions.values()].filter((s) => sessDay(s) === sel)
      info = `<b>${fmtMed.format(d)}</b> · ${v ? `<b>${nf.format(v)}</b> reps in ${plural(n.reduce((a, s) => a + s.sets.length, 0), 'set')}${v >= goal ? ' · goal hit' : ''}` : 'rest day'}`
    } else {
      const active = vals.filter((v) => v > 0).length, met = vals.filter((v) => v >= goal).length
      info = `<b>${active}</b> active ${active === 1 ? 'day' : 'days'} · goal hit on <b>${met}</b>`
    }
    const first = S.tests[0], last = S.tests[S.tests.length - 1]
    const gain = first && last && last !== first ? last.sets[0] - first.sets[0] : 0
    return `<div class="sec after"><h2>Last 14 days</h2><span>${S.streak ? `${plural(S.streak, 'day')} in a row` : 'Start a streak today'}</span></div>
<div class="card hist after"><div class="bars"><div class="goalln" style="top:${(8 + gy * 1.07).toFixed(1)}px"><span>${nf.format(goal)}</span></div>${bars}</div><div class="dayinfo">${info}</div></div>
<div class="tiles after">
<div class="tile"><small>Lifetime reps</small><b>${nf.format(S.life)}</b><em class="mu">${plural(sessions.size, 'workout')}</em></div>
<div class="tile"><small>Best single set</small><b>${nf.format(S.bestSet)}</b><em class="mu">${S.bestSet ? 'personal record' : 'no sets yet'}</em></div>
<div class="tile"><small>Max test</small><b>${last ? last.sets[0] : '—'}</b><em class="${gain > 0 ? '' : 'mu'}">${gain > 0 ? `+${gain} since ${fmtDay.format(new Date(first.t))}` : last ? fmtDay.format(new Date(last.t)) : 'not taken yet'}</em></div>
<div class="tile"><small>Best day</small><b>${nf.format(S.bestDay)}</b><em class="mu">${S.bestDay ? 'reps in one day' : 'log a set'}</em></div>
</div>`
  }
  function logHtml() {
    const list = sorted()
    const rows = (showAll ? list : list.slice(0, 6)).map((s, i) => {
      const k = sessDay(s), d = new Date(s.t)
      const when = k === todayKey ? `Today, ${fmtTime.format(d)}` : k === keyOf(addDays(todayD(), -1)) ? `Yesterday, ${fmtTime.format(d)}` : fmtMed.format(d)
      const title = s.kind === 'plan' ? posLabel(s.pos || 0) : s.kind === 'test' ? 'Max test' : s.sets.length > 1 ? 'Quick sets' : 'Quick set'
      const bub = s.kind === 'plan' ? `<span class="bub p">${ic(I.flame)}</span>` : s.kind === 'test' ? `<span class="bub t">${ic(I.bolt)}</span>` : `<span class="bub">${ic(I.plus)}</span>`
      return `<div class="row" style="animation-delay:${Math.min(i, 8) * 30}ms">${bub}<div class="tx"><b><span class="tt">${title}</span>${s.sample ? '<span class="tag">Example</span>' : ''}</b><small>${when} · ${s.sets.join(' · ')}</small></div><span class="n">${nf.format(sum(s.sets))}</span>${s.sample ? '' : `<button class="rm" data-act="rm" data-id="${esc(s.id)}" aria-label="Delete workout">${ic(I.x)}</button>`}</div>`
    }).join('')
    return `<div class="sec after"><h2>Workouts</h2><span>${plural(list.length, 'workout')}</span></div>
<div class="card log after">${rows || '<div class="none">No workouts yet — tap <b>Quick set</b> and count your first reps.</div>'}${list.length > 6 ? `<button class="more" data-act="more">${showAll ? 'Show less' : `Show all ${list.length}`}</button>` : ''}</div>`
  }
  function renderAll(anim) {
    if (!loaded) return
    todayKey = keyOf(todayD())
    const S = stats()
    const top = scroller.scrollTop
    if (anim) shown = 0
    scroller.classList.toggle('anim', !!anim && !reduced)
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${fmtLong.format(new Date())}</div><h1>Push-ups</h1></div>
<div class="streak ${S.streak ? '' : 'off'}" aria-label="Day streak">${ic(I.flame)}${S.streak}</div><button class="ib" data-act="settings" aria-label="Settings">${ic(I.gear)}</button></div>
${hasSamples() ? '<div class="banner"><span>These are example workouts so you can see how it works.</span><button data-act="clear-ex">Clear</button></div>' : ''}
${heroHtml(S)}${planHtml()}${histHtml(S)}${logHtml()}`
    scroller.scrollTop = top
    tweenNum(scroller.querySelector('[data-n]'), S.today)
  }

  // ───────────────────────── workout ─────────────────────────
  // live = { kind, pos?, targets (null for free), sets: [], cur, phase: 'count'|'rest'|'done', restEnd, t0, saved? }
  function startWorkout(kind) {
    if (live && live.phase !== 'done') { renderWo(); return }
    if (kind === 'start' && plan && plan.pos < PLAN_LEN) live = { kind: 'plan', pos: plan.pos, targets: planSets(plan.max, plan.pos), sets: [], cur: 0, phase: 'count', t0: Date.now() }
    else if (kind === 'test') live = { kind: 'test', targets: null, prev: plan?.max ?? null, sets: [], cur: 0, phase: 'count', t0: Date.now() }
    else live = { kind: 'free', targets: null, sets: [], cur: 0, phase: 'count', t0: Date.now() }
    saveState(); renderWo(); wakeOn()
    tone(660, 0.08, 0.08)
  }
  const curTarget = () => (live?.targets ? live.targets[live.sets.length] : null)
  const isLastSet = () => !!live?.targets && live.sets.length === live.targets.length - 1
  function woTitle() {
    if (live.kind === 'plan') return { small: posLabel(live.pos), big: live.phase === 'done' ? 'Workout done' : live.phase === 'rest' ? `Rest · next set ${live.sets.length + 1} of 5` : `Set ${live.sets.length + 1} of ${live.targets.length}` }
    if (live.kind === 'test') return { small: 'Max test', big: live.phase === 'done' ? 'Test done' : 'One set, as many as you can' }
    return { small: 'Quick set', big: live.phase === 'done' ? 'Nice work' : live.phase === 'rest' ? 'Rest' : live.sets.length ? `Set ${live.sets.length + 1}` : 'Count your reps' }
  }
  function stripHtml() {
    if (live.targets) {
      return live.targets.map((t, i) => {
        if (i < live.sets.length) return `<span class="chip d ${live.sets[i] < t ? 'short' : ''}">${live.sets[i]}</span>`
        return `<span class="chip ${i === live.sets.length && live.phase === 'count' ? 'c' : ''}">${t}${i === live.targets.length - 1 ? '+' : ''}</span>`
      }).join('')
    }
    if (!live.sets.length) return ''
    return live.sets.slice(-5).map((n) => `<span class="chip d">${n}</span>`).join('') + (live.phase === 'count' ? '<span class="chip c">…</span>' : '')
  }
  const R = 108, CIRC = 2 * Math.PI * R
  function padHtml() {
    const tg = curTarget()
    const of = live.kind === 'test' ? (live.prev != null ? `last test <b>${live.prev}</b>` : 'go to failure') : tg ? `of <b>${tg}${isLastSet() ? '+' : ''}</b>` : `rep${live.cur === 1 ? '' : 's'}`
    return `<button class="pad" data-w="tap" aria-label="Count a rep">
<svg class="ring" viewBox="-12 -12 264 264" aria-hidden="true"><circle cx="120" cy="120" r="${R}" fill="none" stroke="var(--inkline)" stroke-width="7"/><circle class="arc" cx="120" cy="120" r="${R}" fill="none" stroke="var(--volt)" stroke-width="9" stroke-linecap="round" stroke-dasharray="${CIRC}" stroke-dashoffset="${CIRC}" transform="rotate(-90 120 120)"/></svg>
<span class="lab"><span class="cnt">${live.cur}</span><span class="of">${of}</span></span></button>`
  }
  function restHtml() {
    const tg = curTarget()
    return `<div class="pad rest" aria-live="polite">
<svg class="ring" viewBox="-12 -12 264 264" aria-hidden="true"><circle cx="120" cy="120" r="${R}" fill="none" stroke="var(--sf2)" stroke-width="7"/><circle class="arc" cx="120" cy="120" r="${R}" fill="none" stroke="var(--actx)" stroke-width="9" stroke-linecap="round" stroke-dasharray="${CIRC}" stroke-dashoffset="0" transform="rotate(-90 120 120)"/></svg>
<span class="lab"><span class="kick">Rest</span><span class="cnt" data-rt>${mmss((live.restEnd - Date.now()) / 1000)}</span><span class="of">${tg ? `next set <b>${tg}${isLastSet() ? '+' : ''}</b> reps` : 'next set when ready'}</span></span></div>`
  }
  function summaryHtml() {
    const total = sum(live.sets)
    let line = '', icon = I.trophy
    if (live.kind === 'plan') {
      const ok = live.sets[4] >= live.targets[4]
      line = ok ? (live.pos + 1 >= PLAN_LEN ? 'That’s the whole plan. <b>Take the final test</b> to see your new max.' : `On to <b>${posLabel(live.pos + 1)}</b>. Rest a day before the next one.`) : `The last set came up short of ${live.targets[4]}, so <b>${posLabel(live.pos)}</b> stays up next. You’ll get it.`
    } else if (live.kind === 'test') {
      const m = live.sets[0] || 0, L = levelOf(m)
      icon = I.bolt
      line = live.prev != null && m > live.prev ? `<b>+${m - live.prev}</b> on your last test. New plan: <b>${L.name}</b>, starting at Week 1 · Day 1.` : `Your plan is set to <b>${L.name}</b> — 18 workouts starting at Week 1 · Day 1.`
    } else {
      const S = stats()
      line = `<b>${nf.format(S.today)}</b> of ${nf.format(settings.goal)} today${S.today >= settings.goal ? ' — daily goal hit.' : '.'}`
    }
    return `<div class="sum"><div class="medal">${ic(icon)}</div><h3>${live.kind === 'test' ? 'Your max' : 'Total reps'}</h3><div class="tot">${total}<small>${live.kind === 'test' ? 'push-ups in a row' : `in ${plural(live.sets.length, 'set')} · ${mmss((Date.now() - live.t0) / 1000)}`}</small></div>
${live.sets.length > 1 ? `<div class="chips">${live.sets.map((n, i) => `<span class="chip ${live.targets && n < live.targets[i] ? 'short' : ''}">${n}</span>`).join('')}</div>` : ''}<p>${line}</p></div>`
  }
  function renderWo() {
    if (!live) { wo.classList.remove('show'); wo.innerHTML = ''; return }
    const T = woTitle()
    let stage, bot
    if (live.phase === 'done') {
      stage = summaryHtml()
      bot = `<div class="wbot" style="grid-template-columns:1fr"><button class="pri hot" data-w="close-done">${ic(I.check)}Done</button></div>`
    } else if (live.phase === 'rest') {
      stage = `<div class="stage">${restHtml()}<div class="whint">${live.kind === 'free' ? `${plural(sum(live.sets), 'rep')} so far. Go again or finish.` : 'Shake out your arms. A beep tells you when to go again.'}</div></div>`
      bot = live.kind === 'free'
        ? `<div class="wbot"><button class="sec2" data-w="finish">${ic(I.flag)}Finish</button><button class="pri" data-w="skip">${ic(I.play)}Next set</button></div>`
        : `<div class="wbot"><button class="sec2" data-w="plus15">+15s</button><button class="pri" data-w="skip">Skip rest</button></div>`
    } else {
      const hint = live.kind === 'test' ? 'Do as many as you can with good form. Tap <b>Finish</b> when you’re done.' : 'Phone on the floor — touch the circle with your <b style="white-space:nowrap">chest or nose</b> at the bottom of each rep.'
      const doneLbl = live.kind === 'test' ? 'Finish test' : live.targets ? (isLastSet() ? 'Finish workout' : 'Done set') : 'Done set'
      stage = `<div class="stage">${padHtml()}<div class="auto"><span>Saving set… tap to keep going</span><i><u></u></i></div><div class="whint">${hint}</div></div>`
      bot = `<div class="wbot"><button class="sec2" data-w="minus" aria-label="Remove one rep">${ic(I.minus)}1</button><button class="pri" data-w="done">${ic(I.check)}${doneLbl}</button></div>`
    }
    const showStrip = live.targets || live.sets.length
    wo.innerHTML = `<div class="wtop"><button class="ib" data-w="close" aria-label="Close workout">${ic(I.x)}</button><div class="wt"><small>${esc(T.small)}</small><b>${esc(T.big)}</b></div><button class="ib" data-w="sound" aria-label="${settings.sound ? 'Mute' : 'Unmute'} sounds">${ic(settings.sound ? I.sound : I.mute)}</button></div>
${live.phase !== 'done' && showStrip ? `<div class="strip">${stripHtml()}</div>` : ''}${stage}${bot}
<div class="wconf"><div class="box"><b>End this workout?</b><p></p><div class="acts"><button class="a1" data-w="end-save">Save and end</button><button class="a2" data-w="end-discard">Discard</button><button class="a3" data-w="end-cancel">Keep going</button></div></div></div>`
    wo.classList.add('show')
    sizePad(); updatePad(false)
    if (live.phase === 'rest') startRestTick()
    if (live.phase === 'done' && !live.cheered) { live.cheered = true; saveState(); confetti(true); tone(523, 0.12, 0.12); tone(659, 0.12, 0.12, 0.12); tone(784, 0.25, 0.14, 0.24) }
  }
  function sizePad() {
    const st = wo.querySelector('.stage'); if (!st) return
    const extra = compact ? 40 : 110
    const s = Math.round(clamp(Math.min(wo.clientWidth - 64, st.clientHeight - extra), 120, 320))
    wo.style.setProperty('--ps', s + 'px')
  }
  function updatePad(bump) {
    if (!live || live.phase !== 'count') return
    const cnt = wo.querySelector('.pad .cnt'), arc = wo.querySelector('.pad .arc'), of = wo.querySelector('.pad .of')
    if (!cnt) return
    cnt.textContent = live.cur
    const tg = curTarget() || (live.kind === 'test' ? live.prev : null)
    const p = tg ? clamp(live.cur / tg, 0, 1) : (live.cur % 10) / 10 || (live.cur ? 1 : 0)
    if (arc) { arc.style.strokeDashoffset = String(CIRC * (1 - p)); arc.setAttribute('stroke', tg && live.cur >= tg ? 'var(--volt)' : 'var(--volt)') }
    if (of && !live.targets && live.kind === 'free') of.textContent = live.cur === 1 ? 'rep' : 'reps'
    if (bump && !reduced) { cnt.classList.remove('bump'); void cnt.offsetWidth; cnt.classList.add('bump') }
    const pri = wo.querySelector('[data-w=done]')
    if (pri) pri.classList.toggle('hot', !!(tg && live.cur >= tg) || (!tg && live.cur > 0))
  }
  let lastTap = 0, autoT = 0
  function cancelAuto() { clearTimeout(autoT); autoT = 0; wo.querySelector('.auto')?.classList.remove('on') }
  function tapRep(e) {
    const now = performance.now()
    if (now - lastTap < 230) return // nose / chest bounce guard
    lastTap = now
    live.cur++
    const tg = curTarget()
    updatePad(true)
    const padEl = wo.querySelector('.pad')
    if (padEl && !reduced) {
      padEl.classList.remove('hit'); void padEl.offsetWidth; padEl.classList.add('hit')
      const r = document.createElement('span'); r.className = 'ripple'; padEl.appendChild(r); setTimeout(() => r.remove(), 650)
    }
    const hitTarget = tg && live.cur === tg
    if (hitTarget) { tone(988, 0.16, 0.14); tone(1318, 0.2, 0.1, 0.09); buzz([20, 40, 30]) } else { tone(live.cur % 10 === 0 ? 880 : 620, 0.05, 0.09); buzz(12) }
    if (live.kind === 'test' && live.prev != null && live.cur === live.prev + 1) { toast('New max! Keep going', null); confetti(false) }
    cancelAuto()
    if (tg && live.cur >= tg && !isLastSet()) {
      const a = wo.querySelector('.auto')
      if (a) { a.classList.add('on'); const u = a.querySelector('u'); u.style.animation = 'none'; void u.offsetWidth; u.style.animation = '' }
      autoT = setTimeout(() => { autoT = 0; if (live && live.phase === 'count' && !ctx.paused) completeSet() }, 3000)
    }
    liveSave()
  }
  let lsT = 0
  const liveSave = () => { clearTimeout(lsT); lsT = setTimeout(saveState, 600) }
  cleanups.push(() => { clearTimeout(lsT); clearTimeout(autoT) })
  function completeSet() {
    cancelAuto()
    if (!live) return
    if (live.cur <= 0 && !live.sets.length) { toast('Count at least one rep first', null); return }
    if (live.kind === 'free' && live.cur <= 0) return finishWorkout()
    if (live.cur > 0 || live.targets) live.sets.push(live.cur)
    live.cur = 0
    const finished = live.kind === 'test' || (live.targets && live.sets.length >= live.targets.length)
    if (finished) return finishWorkout()
    live.phase = 'rest'
    live.restEnd = Date.now() + settings.rest * 1000
    tone(784, 0.1, 0.1); buzz(30)
    saveState(); renderWo()
    if (loaded) renderAll(false)
  }
  let restT = 0
  function startRestTick() {
    clearInterval(restT)
    if (ctx.paused) return
    const tickF = () => {
      if (!live || live.phase !== 'rest') { clearInterval(restT); restT = 0; return }
      const left = (live.restEnd - Date.now()) / 1000
      const el = wo.querySelector('[data-rt]'), arc = wo.querySelector('.pad.rest .arc')
      if (el) el.textContent = mmss(left)
      if (arc) arc.style.strokeDashoffset = String(CIRC * (1 - clamp(left / settings.rest, 0, 1)))
      if (left <= 3.05 && left > 0 && Math.ceil(left) !== live._beep) { live._beep = Math.ceil(left); tone(520, 0.07, 0.08) }
      if (left <= 0) { clearInterval(restT); restT = 0; endRest(true) }
    }
    tickF(); restT = setInterval(tickF, 250)
  }
  function endRest(beep) {
    if (!live) return
    live.phase = 'count'; live.cur = 0; live._beep = null
    if (beep) { tone(880, 0.18, 0.14); tone(1175, 0.24, 0.12, 0.16); buzz([40, 60, 40]) }
    saveState(); renderWo()
  }
  cleanups.push(() => clearInterval(restT))
  async function finishWorkout() {
    if (!live) return
    live.phase = 'done'
    const rec = { id: uid(), t: Date.now(), kind: live.kind, sets: live.sets.slice() }
    if (live.kind === 'plan') { rec.pos = live.pos; rec.targets = live.targets.slice() }
    if (sum(rec.sets) > 0 || live.kind === 'test') {
      sessions.set(rec.id, rec)
      put('s:' + rec.id, rec)
      if (live.kind === 'plan' && plan && plan.pos === live.pos && rec.sets[4] >= rec.targets[4]) { plan = { ...plan, pos: plan.pos + 1, sample: false }; put('plan', plan) }
      if (live.kind === 'test') { plan = { max: rec.sets[0] || 0, pos: 0, start: Date.now(), sample: false }; put('plan', plan) }
    }
    saveState(); renderWo(); renderAll(false)
  }
  function closeWo() {
    cancelAuto(); clearInterval(restT); restT = 0
    live = null; saveState(); renderWo(); wakeOff()
    renderAll(false)
  }
  wo.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('[data-w=tap]')
    if (!b || !live || live.phase !== 'count') return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    tapRep(e)
  })
  wo.addEventListener('click', (e) => {
    const b = e.target.closest('[data-w]'); if (!b || !live) return
    const a = b.dataset.w
    if (a === 'tap') return
    if (a === 'done') return completeSet()
    if (a === 'minus') { cancelAuto(); live.cur = Math.max(0, live.cur - 1); updatePad(false); liveSave(); return }
    if (a === 'finish') { clearInterval(restT); restT = 0; return finishWorkout() }
    if (a === 'skip') { clearInterval(restT); restT = 0; return endRest(false) }
    if (a === 'plus15') { live.restEnd += 15000; saveState(); return startRestTick() }
    if (a === 'sound') { settings = { ...settings, sound: !settings.sound }; put('settings', settings); b.innerHTML = ic(settings.sound ? I.sound : I.mute); if (settings.sound) tone(660, 0.06, 0.08); return }
    if (a === 'close-done') return closeWo()
    if (a === 'close') {
      const n = sum(live.sets) + (live.cur || 0)
      if (live.phase === 'done' || n === 0) return closeWo()
      cancelAuto()
      const cf = wo.querySelector('.wconf'); cf.querySelector('p').textContent = `You’ve done ${plural(n, 'rep')} so far.${live.kind === 'plan' ? ' Saving keeps your plan on this day.' : ''}`
      cf.classList.add('on'); return
    }
    if (a === 'end-cancel') return wo.querySelector('.wconf').classList.remove('on')
    if (a === 'end-discard') { closeWo(); toast('Workout discarded', null); return }
    if (a === 'end-save') {
      if (live.cur > 0) live.sets.push(live.cur)
      live.cur = 0
      const rec = { id: uid(), t: Date.now(), kind: live.kind === 'test' ? 'test' : live.kind, sets: live.sets.slice() }
      if (live.kind === 'plan') { rec.pos = live.pos; rec.targets = live.targets.slice(0, rec.sets.length) }
      if (live.kind === 'test') { plan = { max: rec.sets[0] || 0, pos: 0, start: Date.now(), sample: false }; put('plan', plan) }
      sessions.set(rec.id, rec); put('s:' + rec.id, rec)
      closeWo(); toast(`Saved ${plural(sum(rec.sets), 'rep')}`, null)
    }
  })

  // ───────────────────────── home actions ─────────────────────────
  let undoFn = null, toastTimer = 0
  function toast(msg, undo) {
    undoFn = undo
    toastEl.querySelector('span').textContent = msg
    toastEl.classList.toggle('nobtn', !undo)
    toastEl.classList.add('on')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 5000 : 2600)
  }
  cleanups.push(() => clearTimeout(toastTimer))
  toastEl.addEventListener('click', (e) => { if (e.target.closest('[data-act=undo]') && undoFn) { const f = undoFn; undoFn = null; toastEl.classList.remove('on'); f() } })

  scroller.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return
    const act = b.dataset.act
    if (act === 'retry') return boot()
    if (!loaded) return
    if (act === 'start' || act === 'free' || act === 'test') return startWorkout(act)
    if (act === 'settings') return openSheet()
    if (act === 'clear-ex') return clearExamples()
    if (act === 'example') { addExamples().then(() => renderAll(true)); return }
    if (act === 'more') { showAll = !showAll; renderAll(false); return }
    if (act === 'day') { selDay = selDay === b.dataset.k ? null : b.dataset.k; saveState(); renderAll(false); return }
    if (act === 'pick') {
      const m = Number(b.dataset.v)
      plan = { max: m, pos: 0, start: Date.now(), sample: false }
      put('plan', plan); renderAll(false)
      toast(`${levelOf(m).name} plan ready — 18 workouts`, null)
      return
    }
    if (act === 'back') {
      if (!plan || plan.pos <= 0) return
      const prev = plan
      plan = { ...plan, pos: plan.pos - 1 }; put('plan', plan); renderAll(false)
      toast(`Back to ${posLabel(plan.pos)}`, () => { plan = prev; put('plan', plan); renderAll(false) })
      return
    }
    if (act === 'rm') {
      const s = sessions.get(b.dataset.id); if (!s) return
      sessions.delete(s.id); renderAll(false); del('s:' + s.id)
      toast(`Deleted ${plural(sum(s.sets), 'rep')}`, () => { sessions.set(s.id, s); put('s:' + s.id, s); renderAll(false) })
    }
  })

  // ───────────────────────── settings sheet ─────────────────────────
  let draft = null
  const RESTS = [45, 60, 90, 120]
  function sheetHtml() {
    return `<div class="shd"><b>Settings</b><button class="ib" data-sact="close" aria-label="Close" style="box-shadow:none;background:var(--sf2)">${ic(I.x)}</button></div>
<div class="lbl">Daily goal</div>
<div class="stepper"><button data-sact="dec" aria-label="Lower goal" ${draft.goal <= 10 ? 'disabled' : ''}>${ic(I.minus)}</button><div class="v"><b>${draft.goal}</b><small>reps a day</small></div><button data-sact="inc" aria-label="Raise goal" ${draft.goal >= 500 ? 'disabled' : ''}>${ic(I.plus)}</button></div>
<div class="lbl">Rest between sets</div>
<div class="segc">${RESTS.map((r) => `<button data-sact="rest" data-v="${r}" class="${draft.rest === r ? 'on' : ''}">${r < 60 ? r + 's' : mmss(r)}</button>`).join('')}</div>
<div class="lbl">Feedback</div>
<button class="tog ${draft.sound ? 'on' : ''}" data-sact="sound">Sound cues<i></i></button>
<button class="tog ${draft.vib ? 'on' : ''}" data-sact="vib">Vibration<i></i></button>
<div class="sact">${plan ? '<button class="del" data-sact="reset">Reset plan</button>' : ''}<button class="save" data-sact="save">Save</button></div>
<div class="sinfo">Rest a day between plan workouts. Too easy? Retake the max test to move up a level.</div>`
  }
  function openSheet() {
    draft = { ...settings }
    toastEl.classList.remove('on'); clearTimeout(toastTimer); undoFn = null
    sbody.innerHTML = sheetHtml()
    layer.classList.add('show')
    void layer.offsetWidth
    layer.classList.add('open')
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    setTimeout(() => { if (!layer.classList.contains('open')) layer.classList.remove('show') }, reduced ? 0 : 340)
  }
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sact]'); if (!b) return
    const a = b.dataset.sact
    if (a === 'close') return closeSheet()
    if (a === 'dec') draft.goal = Math.max(10, draft.goal - 10)
    else if (a === 'inc') draft.goal = Math.min(500, draft.goal + 10)
    else if (a === 'rest') draft.rest = Number(b.dataset.v)
    else if (a === 'sound') draft.sound = !draft.sound
    else if (a === 'vib') draft.vib = !draft.vib
    else if (a === 'save') {
      settings = { ...draft }; put('settings', settings); closeSheet(); renderAll(false)
      toast(`Goal ${settings.goal} reps · ${settings.rest}s rest`, null); return
    } else if (a === 'reset') {
      const prev = plan; plan = null; del('plan'); closeSheet(); renderAll(false)
      toast('Plan reset', () => { plan = prev; put('plan', plan); renderAll(false) }); return
    }
    sbody.innerHTML = sheetHtml()
  })
  {
    let y0 = null, dy = 0, t0 = 0
    const start = (e) => {
      if (!e.target.closest('.grab, .shd') || e.target.closest('button')) return
      y0 = e.touches ? e.touches[0].clientY : e.clientY; dy = 0; t0 = Date.now(); panel.classList.add('drag')
    }
    const move = (e) => {
      if (y0 == null) return
      dy = Math.max(0, (e.touches ? e.touches[0].clientY : e.clientY) - y0)
      panel.style.transform = `translateY(${dy}px)`
      if (e.cancelable) e.preventDefault()
    }
    const end = () => {
      if (y0 == null) return
      panel.classList.remove('drag')
      const fast = dy > 40 && Date.now() - t0 < 250
      y0 = null
      if (dy > 110 || fast) closeSheet(); else panel.style.transform = ''
    }
    panel.addEventListener('touchstart', start, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', end)
  }

  // ───────────────────────── lifecycle ─────────────────────────
  let tick = 0
  const startTick = () => {
    clearInterval(tick)
    tick = setInterval(() => {
      if (ctx.paused || !loaded) return
      const k = keyOf(todayD())
      if (k !== todayKey) { todayKey = k; renderAll(true) }
    }, 60000)
  }
  cleanups.push(() => clearInterval(tick))
  cleanups.push(ctx.onPause?.(() => {
    clearInterval(tick); tick = 0; clearInterval(restT); restT = 0; cancelAnimationFrame(raf); raf = 0
    if (autoT) cancelAuto()
    saveState(); wakeOff()
  }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => {
    startTick()
    if (loaded) renderAll(keyOf(todayD()) !== todayKey)
    if (live) { if (live.phase === 'rest' && Date.now() >= live.restEnd) endRest(false); else renderWo(); if (live && live.phase !== 'done') wakeOn() }
    kick()
  }) || (() => {}))
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); if (loaded) renderAll(false) }) || (() => {}))
  try { const ro = new ResizeObserver(() => sizeCheck()); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  async function boot() {
    loaded = false
    try {
      await load()
      loaded = true
      compact = isCompact()
      app.classList.toggle('compact', compact)
      renderAll(true)
      startTick()
      if (live && Date.now() - (live.t0 || 0) > 6 * 36e5) {
        // a workout left open for hours: keep what was counted, close it
        const sets = live.phase === 'done' ? [] : live.sets.concat(live.cur > 0 ? [live.cur] : [])
        if (sum(sets) > 0) { const rec = { id: uid(), t: live.t0 || Date.now(), kind: live.kind === 'plan' ? 'plan' : 'free', sets }; if (live.kind === 'plan') { rec.pos = live.pos; rec.targets = live.targets.slice(0, sets.length) } sessions.set(rec.id, rec); put('s:' + rec.id, rec) }
        live = null; saveState(); renderAll(false)
      }
      if (live) { if (live.phase === 'rest' && Date.now() >= live.restEnd) endRest(false); else renderWo() }
    } catch (e) {
      scroller.innerHTML = `<div class="card err">${ic(I.bolt)}<b>Couldn’t load your workouts</b><p>${esc(e?.message || 'Something went wrong.')}</p><button data-act="retry">Try again</button></div>`
    }
  }
  await boot()
}
