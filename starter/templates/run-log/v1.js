// nexow:mobile-ready
// Run Log — log runs in seconds, watch the week fill up a running track, and see your
// personal bests fall. Distance + time in, pace out; a 12-week volume chart (distance, time
// or pace), best efforts for the mile, 5K, 10K and half, the longest run and biggest week,
// and a week-grouped history with a pace bar per run.
//
// BEST EFFORTS are estimated from a run's AVERAGE pace: a 6.4 mi run at 8:30/mi counts as a
//   26:24 5K. Only runs at least as long as the distance count. Said plainly in the UI.
// WEEKS start on Monday (training weeks), in the device's local time.
//
// STORAGE (ctx.store — one key per run, so two devices never clobber each other)
//   run:<id>  -> { id, d: 'YYYY-MM-DD' local date, m: meters, s: seconds,
//                  type: 'easy'|'tempo'|'long'|'intervals'|'race', feel: 1..5|null,
//                  note: string, at: ms of the last edit, sample?: true on example runs }
//   settings  -> { unit: 'mi' | 'km', goal: weekly goal in meters }
//   meta      -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI prefs only: chart ('dist'|'time'|'pace'), all (history expanded), goalSeen.
// Nothing touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('rlw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })
  const timers = new Set()
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn() }, ms); timers.add(id); return id }
  cleanups.push(() => { timers.forEach(clearTimeout); timers.clear() })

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
    // Signature: a "finish line" rose → ember gradient, with a cool violet for easy effort.
    const ac = dark ? '#ff4f87' : '#e01e5a'
    const ac2 = dark ? '#ffa24a' : '#f2711c'
    const cool = dark ? '#9d8cff' : '#6c5ce7'
    const bg = dark ? mix(bg0, '#1c0710', 0.5) : mix(bg0, '#fdeef2', 0.72)
    const sf = dark ? mix(bg, '#ffffff', 0.055) : '#ffffff'
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.065),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.4),
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#ffffff', '#4a0f22', 0.1),
      '--grid': dark ? mix(bg, tx, 0.1) : mix('#ffffff', '#4a0f22', 0.075),
      '--ac': ac,
      '--ac2': ac2,
      '--cool': cool,
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.1),
      '--ac-ink': '#ffffff',
      '--good': dark ? '#4fdc9a' : '#0c9a5c',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(80,10,30,.05), 0 8px 26px rgba(80,10,30,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(40,6,18,.34)',
      '--grad': `linear-gradient(90deg,${ac},${ac2})`,
      // fills that carry white text: deeper ends so the label keeps ≥4.5:1 in both themes
      '--gradf': 'linear-gradient(90deg,#d81b56,#c9460b)',
      '--track': dark ? mix(bg, '#ffffff', 0.09) : mix('#ffffff', ac, 0.09)
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const MI = 1609.344
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y || 2000, (m || 1) - 1, d || 1) }
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || '')) && !isNaN(parseKey(k))
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayKey = () => keyOf(new Date())
  const shiftKey = (k, n) => keyOf(addDays(parseKey(k), n))
  const dayDiff = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 864e5)
  const weekOf = (k) => { const d = parseKey(k); return keyOf(addDays(d, -((d.getDay() + 6) % 7))) }
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtMonD = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtMD = new Intl.DateTimeFormat(LOC, { month: 'numeric', day: 'numeric' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const nf1 = new Intl.NumberFormat(LOC, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const nf2 = new Intl.NumberFormat(LOC, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const nf0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  let unit = 'mi'
  const U = () => (unit === 'mi' ? MI : 1000)
  const toU = (m) => m / U()
  const fmtDist = (m, dp) => { const v = toU(m); return (dp === 1 || v >= 100 ? nf1 : nf2).format(v) }
  const fmtDistShort = (m) => { const v = toU(m); return v >= 10 ? nf1.format(v) : nf2.format(v) }
  const fmtDur = (s) => {
    s = Math.round(s)
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60
    return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`
  }
  const fmtHm = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h ${pad(m)}m` : `${m} min` }
  const paceOf = (r) => (r.m > 0 ? r.s / toU(r.m) : 0)
  const fmtPace = (sec) => { if (!isFinite(sec) || sec <= 0) return '–'; sec = Math.round(sec); return `${Math.floor(sec / 60)}:${pad(sec % 60)}` }
  const uLbl = () => unit
  const pLbl = () => '/' + unit
  const dayLabel = (k) => { const n = dayDiff(k, todayKey()); return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : fmtMed.format(parseKey(k)) }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    shoe: '<path d="M3 16.5V9.8c0-.5.5-.9 1-.7l3 1.2 2.6-3.4c.3-.4.9-.4 1.2 0L13 9.5l5.6 2.1A4 4 0 0 1 21 15.3v1.2c0 .8-.7 1.5-1.5 1.5h-15A1.5 1.5 0 0 1 3 16.5zM3 14.5h18M9 11l1.4 1.5M11.6 10l1.3 1.6"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    bolt: '<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>',
    trophy: '<path d="M7.5 4.5h9v4a4.5 4.5 0 0 1-9 0zM7.5 6.5H4.5a3 3 0 0 0 3 4M16.5 6.5h3a3 3 0 0 1-3 4M12 13v3.5M8.5 20h7M9.5 16.5h5V20h-5z"/>',
    flag: '<path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/>',
    chev: '<path d="M8 10l4 4 4-4"/>',
    route: '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.8"/>',
    flame: '<path d="M12 21c-3.6 0-6-2.4-6-5.6 0-3.3 2.6-4.9 3.4-8.4 2 1.2 3 3 3 4.6 1-.6 1.6-1.6 1.8-2.8 2 1.6 3.8 4 3.8 6.6 0 3.2-2.4 5.6-6 5.6z"/>'
  }
  const TYPES = [['easy', 'Easy'], ['tempo', 'Tempo'], ['long', 'Long'], ['intervals', 'Intervals'], ['race', 'Race']]
  const TYPE_LBL = Object.fromEntries(TYPES)
  const FEELS = ['Rough', 'Heavy', 'OK', 'Good', 'Great']

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'rl-app'
  app.innerHTML = `
<style>
#root.rlw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.rlw>#rl-app{overflow:hidden!important;min-height:0}
#rl-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#rl-app *{box-sizing:border-box}
#root #rl-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s}
#root #rl-app svg{max-height:none!important;max-width:none!important}
#root #rl-app :is(h1,h2,h3,p,label,li){overflow-wrap:normal}
#root #rl-app :is(.add,.cta,.seg button,.chip,.qd,.tp,.fl,.nb,.save,.del,.iconbtn,.row,.more,.ghost,.hero,.pb,.gp):active{transform:scale(.965)}
#rl-app .ic{width:20px;height:20px;flex:none}
#rl-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#rl-app .hd{display:flex;align-items:center;gap:10px;padding:2px 2px 0}
#rl-app .hd .t{flex:1;min-width:0}
#rl-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden}
#rl-app .eyebrow .ic{width:16px;height:16px}
#rl-app .eyebrow .wk{color:var(--mu);letter-spacing:.06em}
#rl-app .eyebrow .xtag{margin-left:2px;padding:1px 6px;border-radius:6px;background:var(--ac-soft);font-size:10px;letter-spacing:.06em}
#rl-app h1{margin:2px 0 0;font-size:clamp(23px,7vw,28px);line-height:1.08;font-weight:850;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .seg{display:flex;padding:3px;border-radius:13px;background:var(--sf2);flex:none}
#root #rl-app .seg button{height:32px;min-width:38px;padding:0 10px;border-radius:10px;font-size:13.5px;font-weight:750;color:var(--mu)}
#root #rl-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(60,6,24,.14)}
#root #rl-app .add{width:48px;height:48px;border-radius:16px;flex:none;display:grid;place-items:center;background:var(--gradf);color:#fff;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 38%,transparent)}
#rl-app .add .ic{width:24px;height:24px}
/* banner */
#rl-app .banner{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600;animation:rl-in .45s both}
#rl-app .banner span{flex:1;min-width:0;line-height:1.3}
#root #rl-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none;box-shadow:var(--shadow)}
/* hero: the weekly lap */
#root #rl-app .hero{position:relative;display:block;width:100%;margin-top:14px;padding:12px 14px 14px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;overflow:hidden;animation:rl-in .5s both;white-space:normal}
#rl-app .hero::after{content:"";position:absolute;right:-60px;top:-80px;width:220px;height:220px;border-radius:50%;background:radial-gradient(closest-side,color-mix(in srgb,var(--ac2) 15%,transparent),transparent);pointer-events:none}
#rl-app .lap{position:relative;width:min(320px,100%);margin:0 auto}
#rl-app .lap svg{display:block;width:100%;height:auto;overflow:visible}
#rl-app .lap .prog{transition:stroke-dashoffset 1.2s cubic-bezier(.25,.8,.25,1)}
#rl-app .lap .runner{transition:opacity .3s .9s}
#rl-app .lapmid{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none}
#rl-app .lapmid .k{font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--mu)}
#rl-app .lapmid .v{display:flex;align-items:baseline;gap:4px;margin-top:1px;line-height:1;white-space:nowrap}
#rl-app .lapmid .v b{font-size:clamp(44px,13.5vw,56px);font-weight:850;letter-spacing:-.05em}
#rl-app .lapmid .v em{font-style:normal;font-size:19px;font-weight:750;color:var(--mu)}
#rl-app .lapmid .g{margin-top:5px;font-size:13px;font-weight:650;color:var(--mu);white-space:nowrap}
#rl-app .lapmid .g b{color:var(--tx);font-weight:800}
#rl-app .lapmid .g.hit{color:var(--good)}
#rl-app .trio{position:relative;display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px}
#rl-app .trio div{padding:9px 6px 8px;border-radius:16px;background:var(--sf2);min-width:0}
#rl-app .trio small{display:block;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#rl-app .trio b{display:block;margin-top:2px;font-size:17px;font-weight:800;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .trio b em{font-style:normal;font-size:12px;color:var(--mu);font-weight:700;margin-left:1px}
#rl-app .trio b.up{color:var(--good)}
#rl-app .trio b.dn{color:var(--ac)}
/* empty */
#rl-app .empty{position:relative;margin-top:14px;padding:22px 20px 20px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;text-align:center;animation:rl-in .5s both}
#rl-app .empty .art{display:block;width:180px;height:auto;margin:0 auto 8px}
#rl-app .empty h2{margin:0;font-size:22px;font-weight:850;letter-spacing:-.02em}
#rl-app .empty p{margin:6px auto 0;max-width:290px;font-size:14px;line-height:1.42;color:var(--mu)}
#rl-app .empty .acts{display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap}
#root #rl-app .cta{height:46px;padding:0 20px;border-radius:23px;background:var(--gradf);color:#fff;font-weight:800;font-size:15px}
#root #rl-app .cta.alt{background:var(--sf2);color:var(--ac)}
/* cards */
#rl-app .card{margin-top:14px;padding:14px 14px 12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:rl-in .5s both}
#rl-app .ch{display:flex;align-items:center;gap:10px}
#rl-app .ch h3{flex:1;min-width:0;margin:0;font-size:clamp(15px,4.4vw,17px);font-weight:800;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #rl-app .ch .seg button{height:30px;min-width:0;padding:0 clamp(6px,2vw,9px);font-size:12.5px}
#rl-app .readw{display:flex;align-items:center;gap:10px;margin-top:10px;min-height:40px;white-space:nowrap;overflow:hidden}
#rl-app .readw b{font-size:26px;font-weight:850;letter-spacing:-.03em}
#rl-app .readw b em{font-style:normal;font-size:14px;font-weight:700;color:var(--mu);margin-left:3px;letter-spacing:0}
#rl-app .readw span{min-width:0;font-size:12.5px;font-weight:650;color:var(--mu);line-height:1.3;overflow:hidden;text-overflow:ellipsis}
#rl-app .readw span i{display:block;font-style:normal;color:var(--tx);font-weight:750}
#rl-app .chartbox{position:relative;margin-top:4px;height:178px;touch-action:pan-y}
#rl-app .chartbox svg{display:block;width:100%;height:178px;overflow:visible}
#rl-app .chartbox .bar{transform-box:fill-box;transform-origin:50% 100%}
#rl-app .anim .bar{animation:rl-grow .7s cubic-bezier(.2,.9,.25,1) both}
#rl-app .anim .pline{stroke-dasharray:1;animation:rl-draw 1s cubic-bezier(.3,.7,.2,1) both}
#rl-app .anim .pdots{animation:rl-fade .5s .6s both}
/* bests */
#rl-app .sec{display:flex;align-items:baseline;gap:8px;margin:22px 4px 8px}
#rl-app .sec h3{flex:1;margin:0;font-size:19px;font-weight:850;letter-spacing:-.02em;white-space:nowrap}
#rl-app .sec small{font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .pbs{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#root #rl-app .pb{position:relative;display:block;text-align:left;padding:12px 13px 11px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0;overflow:hidden;animation:rl-in .5s both;white-space:normal}
#rl-app .pb .k{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#rl-app .pb .k .ic{width:15px;height:15px;color:var(--ac)}
#rl-app .pb .v{display:block;margin-top:5px;font-size:23px;font-weight:850;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .pb .v em{font-style:normal;font-size:13px;font-weight:700;color:var(--mu);margin-left:3px;letter-spacing:0}
#rl-app .pb .s{display:block;margin-top:1px;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .pb.lock{background:transparent;box-shadow:none;border:1.5px dashed var(--hair)}
#rl-app .pb.lock .v{color:var(--mu);font-size:15px;font-weight:700;letter-spacing:0;margin-top:9px;white-space:normal;line-height:1.25}
#rl-app .pb.fresh::before{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 2px var(--ac);animation:rl-fade .4s both}
#rl-app .pb .nw{position:absolute;top:10px;right:10px;padding:2px 7px;border-radius:8px;background:var(--gradf);color:#fff;font-size:10px;font-weight:850;letter-spacing:.06em}
#rl-app .sec .fl14{width:14px;height:14px;vertical-align:-2px;margin-right:3px;color:var(--ac2)}
#rl-app .fine{margin:8px 6px 0;font-size:12px;color:var(--mu);line-height:1.4}
/* history */
#rl-app .list{border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:rl-in .5s both}
#rl-app .wh{display:flex;align-items:baseline;gap:8px;padding:11px 14px 3px;border-top:1px solid var(--hair)}
#rl-app .wh:first-child{border-top:0}
#rl-app .wh b{flex:1;font-size:12px;font-weight:850;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#rl-app .wh span{font-size:12.5px;font-weight:750;color:var(--tx);white-space:nowrap}
#root #rl-app .row{display:flex;align-items:center;gap:12px;width:100%;min-height:64px;padding:9px 14px;text-align:left;animation:rl-in .45s both}
#rl-app .row .dt{width:42px;height:46px;flex:none;border-radius:14px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.05}
#rl-app .row .dt b{font-size:17px;font-weight:850}
#rl-app .row .dt small{font-size:10.5px;color:var(--mu);font-weight:800;text-transform:uppercase;letter-spacing:.04em}
#rl-app .row .mid{flex:1;min-width:0}
#rl-app .row .l1{display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden}
#rl-app .row .l1 b{font-size:17px;font-weight:850;letter-spacing:-.02em}
#rl-app .row .l1 b em{font-style:normal;font-size:12.5px;color:var(--mu);font-weight:700;margin-left:2px}
#rl-app .tg{display:inline-block;padding:1px 7px;border-radius:7px;background:var(--sf2);color:var(--mu);font-size:11px;font-weight:800;letter-spacing:.02em}
#rl-app .tg.race{background:var(--ac-soft);color:var(--ac)}
#rl-app .tg.ex{background:transparent;border:1px solid var(--hair);font-size:10px;letter-spacing:.06em}
@media (max-width:379px){#rl-app .tg.ex{display:none}}
#rl-app .row.ex .dt{background:transparent;border:1.5px dashed var(--hair)}
#rl-app .tg.pbt{background:var(--gradf);color:#fff;font-size:10px;letter-spacing:.06em}
#rl-app .pbar{position:relative;display:block;height:6px;margin-top:7px;border-radius:3px;background:var(--sf2);overflow:hidden}
#rl-app .pbar i{position:absolute;left:0;top:0;bottom:0;border-radius:3px;transform-origin:left;animation:rl-barx .8s cubic-bezier(.2,.8,.2,1) both}
#rl-app .row .rt{flex:none;text-align:right;line-height:1.2}
#rl-app .row .rt b{display:block;font-size:15.5px;font-weight:800;white-space:nowrap}
#rl-app .row .rt small{display:block;font-size:12.5px;color:var(--mu);font-weight:650;white-space:nowrap}
#root #rl-app .row+.row{border-top:1px solid var(--hair)}
#root #rl-app .more{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:48px;border-top:1px solid var(--hair);color:var(--ac);font-weight:750;font-size:14px}
#rl-app .more .ic{width:18px;height:18px;transition:transform .2s}
#rl-app .more.up .ic{transform:rotate(180deg)}
#rl-app .note{margin:14px 6px 0;font-size:12px;color:var(--mu);text-align:center;line-height:1.45}
/* skeleton + error */
#rl-app .sk{border-radius:22px;background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:rl-sh 1.3s linear infinite}
#rl-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#rl-app .err b{display:block;font-size:18px;font-weight:800}
#rl-app .err p{margin:6px 0 16px;color:var(--mu);font-size:14px}
#root #rl-app .err button{height:46px;padding:0 24px;border-radius:23px;background:var(--gradf);color:#fff;font-weight:800}
/* sheet */
#rl-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important}
#rl-app .layer.show{display:block}
#rl-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#rl-app .layer.open .scrim{opacity:1}
#root #rl-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:94%!important;max-width:none!important;width:100%;display:flex;flex-direction:column;overflow:hidden;border-radius:28px 28px 0 0;background:var(--sf);box-shadow:0 -10px 40px rgba(40,4,16,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1)}
#root #rl-app .layer.open .panel{transform:translateY(0)}
#root #rl-app .panel.drag{transition:none}
#rl-app .grab{display:grid;place-items:center;height:22px;flex:none;cursor:grab;touch-action:none}
#rl-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#rl-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 18px max(14px,env(safe-area-inset-bottom))}
#rl-app .shd{display:flex;align-items:center;gap:10px;padding:2px 0 4px;touch-action:none}
#rl-app .shd b{flex:1;font-size:20px;font-weight:850;letter-spacing:-.02em}
#root #rl-app .iconbtn{width:40px;height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none}
#rl-app .lbl{display:flex;justify-content:space-between;margin:12px 2px 7px;font-size:12.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#rl-app .lbl span{text-transform:none;letter-spacing:0;font-weight:650}
#root #rl-app .chips{max-width:none!important;display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:0 -18px;padding:0 18px 2px;touch-action:pan-x}
#rl-app .chips::-webkit-scrollbar{display:none}
#root #rl-app .chip{position:relative;flex:none;width:50px;height:56px;border-radius:16px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1}
#rl-app .chip small{font-size:11px;font-weight:750;color:var(--mu)}
#rl-app .chip b{font-size:18px;font-weight:850}
#rl-app .chip.has::after{content:"";position:absolute;bottom:5px;width:5px;height:5px;border-radius:50%;background:var(--ac)}
#root #rl-app .chip.on{background:var(--tx);color:var(--sf)}
#rl-app .chip.on small{color:inherit;opacity:.75}
#rl-app .chip.on.has::after{background:var(--ac2)}
#rl-app .fields{display:grid;grid-template-columns:1fr 1.1fr;gap:10px}
#rl-app .fbox{position:relative;padding:9px 12px 8px;border-radius:18px;background:var(--sf2);min-width:0}
#rl-app .fbox:focus-within{box-shadow:inset 0 0 0 2px var(--ac)}
#rl-app .fbox small{display:block;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu)}
#rl-app .fin{display:flex;align-items:baseline;gap:3px;margin-top:2px}
#root #rl-app .fin input{width:100%;min-width:0;max-width:none!important;min-height:0;height:40px;padding:0;border:0;outline:0;background:none;color:var(--tx);font:inherit;font-size:32px!important;font-weight:850;letter-spacing:-.03em;font-variant-numeric:tabular-nums;-webkit-user-select:text;user-select:text;caret-color:var(--ac)}
#root #rl-app .fin input::placeholder{color:color-mix(in srgb,var(--mu) 55%,transparent)}
#rl-app .fin em{font-style:normal;font-size:15px;font-weight:750;color:var(--mu)}
#root #rl-app .fin input.dist{width:4.2ch;flex:none}
#root #rl-app .tin input{width:2.05ch;text-align:center;font-size:clamp(24px,7.6vw,32px)!important}
#root #rl-app .tin input.hh{width:1.4ch}
#rl-app .tin i{font-style:normal;font-size:clamp(20px,6vw,26px);font-weight:800;color:var(--mu)}
#rl-app .qds{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}
#root #rl-app .qd{height:36px;padding:0 12px;border-radius:12px;background:var(--sf2);font-size:13.5px;font-weight:750;color:var(--tx)}
#root #rl-app .qd.on{background:var(--ac-soft);color:var(--ac)}
#rl-app .pace{display:flex;align-items:center;gap:12px;margin-top:12px;padding:12px 14px;border-radius:18px;background:linear-gradient(120deg,color-mix(in srgb,var(--ac) 12%,var(--sf)),color-mix(in srgb,var(--ac2) 12%,var(--sf)));min-height:66px}
#rl-app .pace .pi{width:40px;height:40px;border-radius:13px;display:grid;place-items:center;background:var(--gradf);color:#fff;flex:none}
#rl-app .pace .pt{flex:1;min-width:0}
#rl-app .pace .pt small{display:block;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu)}
#rl-app .pace .pt b{display:block;font-size:24px;font-weight:850;letter-spacing:-.03em;line-height:1.1;white-space:nowrap}
#rl-app .pace .pt b em{font-style:normal;font-size:13px;color:var(--mu);font-weight:700;margin-left:2px;letter-spacing:0}
#rl-app .pace .pc{flex:none;max-width:46%;text-align:right;font-size:12.5px;font-weight:700;color:var(--mu);line-height:1.3;white-space:normal}
#rl-app .pace .pc.f{color:var(--ac)}
#rl-app .tps{display:flex;gap:6px}
#root #rl-app .tp{flex:1 1 auto;height:38px;padding:0 6px;border-radius:19px;background:var(--sf2);font-size:14px;font-weight:750;color:var(--tx)}
#root #rl-app .tp.on{background:var(--tx);color:var(--sf)}
#rl-app .fls{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}
#root #rl-app .fl{height:50px;border-radius:15px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;font-size:11.5px;font-weight:750;color:var(--mu)}
#rl-app .fl i{display:block;width:16px;height:6px;border-radius:3px;background:currentColor;opacity:.35}
#root #rl-app .fl.on{background:var(--ac-soft);color:var(--ac)}
#rl-app .fl.on i{opacity:1}
#root #rl-app .notein{width:100%;max-width:none!important;height:46px;min-height:0;padding:0 14px;border-radius:15px;border:0;outline:0;background:var(--sf2);color:var(--tx);font:inherit;font-size:16px!important;-webkit-user-select:text;user-select:text}
#root #rl-app .notein:focus{box-shadow:inset 0 0 0 2px var(--ac)}
#rl-app .serr{min-height:18px;margin-top:8px;font-size:13px;color:var(--ac);text-align:center;font-weight:650}
#rl-app .sact{position:sticky;bottom:0;z-index:2;display:flex;gap:10px;padding:8px 0 4px;background:var(--sf)}
#root #rl-app .del{height:52px;padding:0 18px;border-radius:26px;color:var(--ac);background:var(--ac-soft);font-weight:750;font-size:15px;display:flex;align-items:center;gap:6px}
#root #rl-app .save{flex:1;height:52px;border-radius:26px;background:var(--gradf);color:#fff;font-weight:850;font-size:16.5px;transition:opacity .2s,transform .14s}
#root #rl-app .save[disabled]{opacity:.42}
/* goal sheet */
#rl-app .gbig{display:flex;align-items:center;justify-content:center;gap:16px;margin-top:10px}
#root #rl-app .nb{width:56px;height:56px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--tx)}
#rl-app .gval{min-width:130px;text-align:center;line-height:1}
#rl-app .gval b{font-size:58px;font-weight:850;letter-spacing:-.05em}
#rl-app .gval em{display:block;margin-top:4px;font-style:normal;font-size:14px;font-weight:700;color:var(--mu)}
#rl-app .gps{display:flex;gap:6px;justify-content:center;margin-top:16px}
#root #rl-app .gp{flex:1 1 0;max-width:60px!important;height:40px;min-width:0;padding:0;border-radius:20px;background:var(--sf2);font-weight:750;font-size:14px}
#root #rl-app .gp.on{background:var(--tx);color:var(--sf)}
#rl-app .ghint{margin:12px 0 4px;text-align:center;font-size:13px;color:var(--mu);font-weight:600}
/* toast + fx */
#root #rl-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:50px;border-radius:22px;background:#2a0b16;color:#fff;font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #rl-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#rl-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:6px}
#root #rl-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ffb3c9;font-weight:800}
#rl-app .toast.noact{padding-right:16px}
#rl-app .toast.noact button{display:none}
#root #rl-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#rl-app.compact .scroll{padding:10px 12px 12px;overflow:hidden}
#root #rl-app.compact :is(.banner,.card,.sec,.pbs,.fine,.list,.note,.hd .seg){display:none}
#rl-app.compact h1{font-size:20px}
#rl-app.compact .eyebrow{font-size:11px}
#root #rl-app.compact .add{width:40px;height:40px;border-radius:14px}
#rl-app.compact .hd{padding:0}
#root #rl-app.compact .hero{margin-top:8px;padding:6px 10px 10px;border-radius:22px}
#rl-app.compact .lap{width:min(250px,100%)}
#rl-app.compact .lapmid .v b{font-size:38px}
#rl-app.compact .lapmid .g{margin-top:3px;font-size:12px}
#rl-app.compact .trio{margin-top:6px;gap:6px}
#rl-app.compact .trio div{padding:6px 4px}
#rl-app.compact .trio b{font-size:15px}
#rl-app.compact .empty{margin-top:10px;padding:14px}
#rl-app.compact .empty .art{width:120px}
#rl-app.compact .empty p{display:none}
@keyframes rl-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes rl-draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes rl-fade{from{opacity:0}to{opacity:1}}
@keyframes rl-grow{from{transform:scaleY(0)}to{transform:none}}
@keyframes rl-barx{from{transform:scaleX(0)}to{transform:none}}
@keyframes rl-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes rl-pop{0%{transform:scale(1)}40%{transform:scale(1.07)}100%{transform:scale(1)}}
@media (prefers-reduced-motion: reduce){#rl-app *,#rl-app *::before{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<canvas class="fx" aria-hidden="true"></canvas>
<div class="layer"><div class="scrim"></div><div class="panel" role="dialog" aria-modal="true"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button type="button">Undo</button></div>`
  root.appendChild(app)
  const $ = (s, el = app) => el.querySelector(s)
  const scroll = $('.scroll')
  const layer = $('.layer')
  const panel = $('.panel')
  const sbody = $('.sbody')
  const fxc = $('canvas.fx')
  const toastEl = $('.toast')
  applyVars()
  // focus / scrollIntoView can scroll an overflow:hidden box — keep the shell pinned
  const pin = (el) => { const f = () => { if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0 } }; el.addEventListener('scroll', f); cleanups.push(() => el.removeEventListener('scroll', f)) }
  pin(app); pin(layer); pin(root)

  // skeleton before the first await
  scroll.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${ic(I.shoe)}Run log</div><h1>Loading your runs…</h1></div></div>
    <div class="sk" style="height:250px;margin-top:14px;border-radius:26px"></div>
    <div class="sk" style="height:250px;margin-top:14px"></div>
    <div class="sk" style="height:150px;margin-top:14px"></div>`

  // ───────────────────────── state ─────────────────────────
  const runs = new Map() // id -> run
  let settings = { unit: 'mi', goal: 20 * MI }
  let seeded = false
  let ui = { chart: 'dist', all: false, goalSeen: '', ...(ctx.state || {}) }
  if (!['dist', 'time', 'pace'].includes(ui.chart)) ui.chart = 'dist'
  let selWeek = null
  let freshPb = new Set()
  let animateNext = true
  const setUi = (p) => { Object.assign(ui, p); try { ctx.setState?.({ ...p }) } catch {} }
  const uid = () => { try { return crypto.randomUUID().slice(0, 12) } catch { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8) } }
  const sane = (r) => r && typeof r === 'object' && validKey(r.d) && r.m > 0 && r.m < 400000 && r.s > 0 && r.s < 360000
  const list = () => [...runs.values()].sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : (b.at || 0) - (a.at || 0)))
  const hasSamples = () => [...runs.values()].some((r) => r.sample)

  // ───────────────────────── stats ─────────────────────────
  const TARGETS = [
    { id: 'mile', label: '1 mile', m: MI, icon: I.bolt },
    { id: '5k', label: '5K', m: 5000, icon: I.flag },
    { id: '10k', label: '10K', m: 10000, icon: I.flag },
    { id: 'half', label: 'Half', m: 21097.5, icon: I.trophy }
  ]
  function bests(arr) {
    const out = {}
    for (const t of TARGETS) {
      let best = null
      for (const r of arr) {
        if (r.m < t.m * 0.995) continue
        const time = (r.s / r.m) * t.m
        if (!best || time < best.time - 0.01) best = { time, run: r }
      }
      out[t.id] = best
    }
    let longest = null
    for (const r of arr) if (!longest || r.m > longest.run.m) longest = { run: r }
    out.longest = longest
    const weeks = weekTotals(arr)
    let bw = null
    for (const [wk, w] of weeks) if (!bw || w.m > bw.m) bw = { wk, ...w }
    out.week = bw
    return out
  }
  function weekTotals(arr) {
    const m = new Map()
    for (const r of arr) {
      const wk = weekOf(r.d)
      const w = m.get(wk) || { m: 0, s: 0, n: 0 }
      w.m += r.m; w.s += r.s; w.n++
      m.set(wk, w)
    }
    return m
  }
  function medianPace(arr) {
    const p = arr.map((r) => r.s / r.m).sort((a, b) => a - b)
    if (!p.length) return 0
    return p[Math.floor(p.length / 2)]
  }
  function weekStreak(weeks) {
    let wk = weekOf(todayKey())
    if (!weeks.has(wk)) wk = shiftKey(wk, -7)
    let n = 0
    while (weeks.has(wk)) { n++; wk = shiftKey(wk, -7) }
    return n
  }

  // ───────────────────────── animation (one loop) ─────────────────────────
  const fx = new Set()
  let raf = 0
  function loop(t) {
    for (const job of [...fx]) { try { if (job.step(t) === false) fx.delete(job) } catch { fx.delete(job) } }
    raf = 0
    if (fx.size && !ctx.paused) raf = requestAnimationFrame(loop)
  }
  const kick = () => { if (!raf && fx.size && !ctx.paused) raf = requestAnimationFrame(loop) }
  const stopFx = () => { cancelAnimationFrame(raf); raf = 0; for (const j of [...fx]) { try { j.end?.() } catch {} } fx.clear() }
  cleanups.push(stopFx)

  function tweenNum(el, to, fmt, ms = 900) {
    if (!el) return
    if (reduced || !isFinite(to)) { el.textContent = fmt(to); return }
    const from = 0
    let t0 = 0
    const job = {
      step(t) {
        if (!el.isConnected) return false
        if (!t0) t0 = t
        const k = Math.min(1, (t - t0) / ms)
        const e = 1 - Math.pow(1 - k, 3)
        el.textContent = fmt(from + (to - from) * e)
        return k < 1
      },
      end() { el.textContent = fmt(to) }
    }
    el.textContent = fmt(from)
    fx.add(job); kick()
  }

  let parts = []
  function burst(x, y, n = 70) {
    if (reduced) return
    const w = app.clientWidth, h = app.clientHeight
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (fxc.width !== Math.round(w * dpr)) { fxc.width = Math.round(w * dpr); fxc.height = Math.round(h * dpr) }
    const cols = [getComputedStyle(app).getPropertyValue('--ac').trim(), getComputedStyle(app).getPropertyValue('--ac2').trim(), getComputedStyle(app).getPropertyValue('--cool').trim(), '#ffd166']
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.1
      const v = 5 + Math.random() * 8
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.4, s: 5 + Math.random() * 5, c: cols[i % cols.length], life: 1 })
    }
    if ([...fx].some((j) => j.confetti)) return
    const g = fxc.getContext('2d')
    const job = {
      confetti: true,
      step() {
        g.setTransform(dpr, 0, 0, dpr, 0, 0)
        g.clearRect(0, 0, w, h)
        for (const p of parts) {
          p.vy += 0.32; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life -= 0.009
          g.save(); g.globalAlpha = Math.max(0, Math.min(1, p.life * 1.6)); g.translate(p.x, p.y); g.rotate(p.r)
          g.fillStyle = p.c; g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); g.restore()
        }
        parts = parts.filter((p) => p.life > 0 && p.y < h + 30)
        if (!parts.length) { g.clearRect(0, 0, w, h); return false }
        return true
      },
      end() { parts = []; g.clearRect(0, 0, fxc.width, fxc.height) }
    }
    fx.add(job); kick()
  }

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, toastAct = null
  function toast(msg, act) {
    clearTimeout(toastT)
    toastEl.querySelector('span').textContent = msg
    toastAct = act || null
    toastEl.classList.toggle('noact', !act)
    toastEl.classList.add('on')
    toastT = setTimeout(() => { toastEl.classList.remove('on'); toastAct = null }, act ? 5200 : 2600)
  }
  toastEl.querySelector('button').addEventListener('click', () => { const a = toastAct; toastAct = null; toastEl.classList.remove('on'); a?.() })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── store io ─────────────────────────
  async function put(k, v) { try { await ctx.store.put(k, v); return true } catch { return false } }
  async function del(k) { try { await ctx.store.delete(k); return true } catch { return false } }

  function sampleRuns() {
    // 12 weeks of believable training: easy runs, a midweek tempo, a growing Sunday long run,
    // a 5K race four weeks ago. Deterministic so the example looks the same everywhere.
    let s = 11
    const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280 }
    const out = []
    const today = todayKey()
    const thisWeek = weekOf(today)
    for (let w = 11; w >= 0; w--) {
      const wk = shiftKey(thisWeek, -7 * w)
      const prog = (11 - w) / 11
      const plan = [
        { dow: 1, type: 'easy', mi: 3.1 + rnd() * 1.2, pace: 9.6 },
        { dow: 3, type: w === 4 ? 'race' : 'tempo', mi: w === 4 ? 3.11 : 4 + rnd(), pace: w === 4 ? 7.55 : 8.25 },
        { dow: 4, type: 'easy', mi: 3 + rnd() * 1.5, pace: 9.7, skip: rnd() < 0.35 },
        { dow: 6, type: 'long', mi: 6 + prog * 4.5 + rnd() * 0.6, pace: 9.4 }
      ]
      if (w === 6) plan[2].type = 'intervals'
      for (const p of plan) {
        if (p.skip) continue
        const d = shiftKey(wk, p.dow)
        if (d > today) continue
        const paceSec = (p.pace - prog * 0.35 + (rnd() - 0.5) * 0.35) * 60
        const m = Math.round(p.mi * MI)
        out.push({ id: 'ex' + d.replace(/-/g, ''), d, m, s: Math.round(paceSec * p.mi), type: p.type, feel: 2 + Math.floor(rnd() * 4), note: p.type === 'race' ? 'Parkrun — negative split!' : '', at: Date.now(), sample: true })
      }
    }
    return out
  }
  async function addSamples() {
    const arr = sampleRuns()
    for (const r of arr) runs.set(r.id, r)
    const ok = (await Promise.all(arr.map((r) => put('run:' + r.id, r)))).every(Boolean)
    if (!ok) toast("Some examples couldn't be saved")
  }

  // ───────────────────────── load ─────────────────────────
  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) { return showError(e) }
    runs.clear()
    for (const row of rows || []) {
      const k = String(row?.key || '')
      const v = row?.value
      if (k.startsWith('run:') && sane(v)) runs.set(v.id || k.slice(4), { ...v, id: v.id || k.slice(4) })
      else if (k === 'settings' && v && typeof v === 'object') settings = { ...settings, ...v }
      else if (k === 'meta' && v?.seeded) seeded = true
    }
    unit = settings.unit === 'km' ? 'km' : 'mi'
    if (!(settings.goal > 0)) settings.goal = 20 * MI
    if (!seeded && !runs.size) {
      seeded = true
      await addSamples()
      put('meta', { seeded: true })
    } else if (!seeded) { seeded = true; put('meta', { seeded: true }) }
    animateNext = true
    draw()
  }
  function showError(e) {
    scroll.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${ic(I.shoe)}Run log</div><h1>Your runs</h1></div></div>
      <div class="err"><b>Couldn't load your runs</b><p>${esc(e?.message || 'Storage is unavailable right now.')}</p><button type="button" data-act="retry">Retry</button></div>`
  }

  // ───────────────────────── views ─────────────────────────
  function lapSvg(frac) {
    // A running track: two straights + two bends, drawn as one stadium path (pathLength 100).
    const W = 300, H = 168, R = 70, x0 = 80, x1 = 220, cy = 84
    const d = `M${150} ${cy + R} H${x1} A${R} ${R} 0 0 0 ${x1} ${cy - R} H${x0} A${R} ${R} 0 0 0 ${x0} ${cy + R} Z`
    const f = clamp(frac, 0, 1)
    const total = 2 * (x1 - x0) + 2 * Math.PI * R
    // point along the path (counter-clockwise from bottom-centre, like a real track)
    const pt = (u) => {
      let L = u * total
      const s1 = x1 - 150
      if (L <= s1) return [150 + L, cy + R]
      L -= s1
      const arc = Math.PI * R
      if (L <= arc) { const a = Math.PI / 2 - L / R; return [x1 + R * Math.cos(a), cy + R * Math.sin(a)] }
      L -= arc
      if (L <= x1 - x0) return [x1 - L, cy - R]
      L -= x1 - x0
      if (L <= arc) { const a = -Math.PI / 2 - L / R; return [x0 + R * Math.cos(a), cy + R * Math.sin(a)] }
      L -= arc
      return [x0 + L, cy + R]
    }
    const [rx, ry] = pt(f)
    const ticks = []
    for (let i = 1; i < 4; i++) { const [tx, ty] = pt(i / 4); ticks.push(`<circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="2.2" fill="var(--sf)" opacity=".9"/>`) }
    return `<svg viewBox="-12 -12 ${W + 24} ${H + 24}" aria-hidden="true">
      <defs><linearGradient id="rl-lg" x1="0" x2="1" y1="1" y2="0"><stop offset="0" stop-color="var(--ac)"/><stop offset="1" stop-color="var(--ac2)"/></linearGradient></defs>
      <path d="${d}" fill="none" stroke="var(--track)" stroke-width="20" stroke-linejoin="round"/>
      <path d="${d}" fill="none" stroke="var(--sf)" stroke-width="1.2" stroke-dasharray="3 5" opacity=".9" transform="translate(0 0)"/>
      ${ticks.join('')}
      <path class="prog" d="${d}" pathLength="100" fill="none" stroke="url(#rl-lg)" stroke-width="20" stroke-linecap="round" stroke-dasharray="100 100" stroke-dashoffset="100" data-to="${(100 - f * 100).toFixed(2)}"/>
      <line x1="150" x2="150" y1="${cy + R - 13}" y2="${cy + R + 13}" stroke="var(--tx)" stroke-width="2.5" stroke-dasharray="3 2.5" opacity=".55"/>
      <g class="runner" style="opacity:0" data-show="${f > 0 ? 1 : 0}"><circle cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" r="12" fill="var(--sf)" stroke="${f >= 1 ? 'var(--good)' : 'var(--ac2)'}" stroke-width="3.5"/><circle cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" r="4.5" fill="${f >= 1 ? 'var(--good)' : 'var(--ac2)'}"/></g>
    </svg>`
  }

  function emptyArt() {
    return `<svg class="art" viewBox="0 0 180 96" aria-hidden="true">
      <defs><linearGradient id="rl-eg" x1="0" x2="1"><stop offset="0" stop-color="var(--ac)"/><stop offset="1" stop-color="var(--ac2)"/></linearGradient></defs>
      <rect x="10" y="12" width="160" height="72" rx="36" fill="none" stroke="var(--track)" stroke-width="14"/>
      <path d="M90 84 H134 A36 36 0 0 0 134 12 H112" fill="none" stroke="url(#rl-eg)" stroke-width="14" stroke-linecap="round"/>
      <circle cx="112" cy="12" r="9" fill="var(--sf)" stroke="var(--ac2)" stroke-width="3"/>
      <line x1="90" x2="90" y1="74" y2="94" stroke="var(--tx)" stroke-width="2" stroke-dasharray="3 2" opacity=".5"/>
    </svg>`
  }

  function chartSvg(weeks, cur, W) {
    const H = 178, top = 12, bot = 22, left = 4, right = 34
    const n = weeks.length
    const cw = (W - left - right) / n
    const mode = ui.chart
    const cols = []
    if (mode === 'pace') {
      const pts = weeks.map((w, i) => ({ i, p: w.n ? w.s / toU(w.m) : null })).filter((x) => x.p)
      if (pts.length < 2) return `<svg viewBox="0 0 ${W} ${H}"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="var(--mu)" font-size="13" font-weight="600">Log a few weeks to see your pace trend</text></svg>`
      let lo = Math.min(...pts.map((x) => x.p)), hi = Math.max(...pts.map((x) => x.p))
      const padv = Math.max(8, (hi - lo) * 0.25); lo -= padv; hi += padv
      const y = (p) => top + ((p - lo) / (hi - lo)) * (H - top - bot) // faster (smaller) = higher
      const cx = (i) => left + cw * i + cw / 2
      const grid = [lo + padv, (lo + hi) / 2, hi - padv].map((p) => `<line x1="${left}" x2="${W - right}" y1="${y(p).toFixed(1)}" y2="${y(p).toFixed(1)}" stroke="var(--grid)" stroke-width="1"/><text x="${W - right + 6}" y="${(y(p) + 4).toFixed(1)}" fill="var(--mu)" font-size="10.5" font-weight="650">${fmtPace(p)}</text>`).join('')
      let path = ''
      pts.forEach((x, k) => { path += (k ? ' L' : 'M') + cx(x.i).toFixed(1) + ' ' + y(x.p).toFixed(1) })
      const area = path + ` L${cx(pts[pts.length - 1].i).toFixed(1)} ${H - bot} L${cx(pts[0].i).toFixed(1)} ${H - bot} Z`
      const dots = pts.map((x) => `<circle cx="${cx(x.i).toFixed(1)}" cy="${y(x.p).toFixed(1)}" r="${x.i === cur ? 6 : 4}" fill="${x.i === cur ? 'var(--ac)' : 'var(--sf)'}" stroke="var(--ac)" stroke-width="2.5"/>`).join('')
      cols.push(grid, `<defs><linearGradient id="rl-pa" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--ac)" stop-opacity=".22"/><stop offset="1" stop-color="var(--ac)" stop-opacity="0"/></linearGradient><linearGradient id="rl-pl" x1="0" x2="1"><stop offset="0" stop-color="var(--ac2)"/><stop offset="1" stop-color="var(--ac)"/></linearGradient></defs>`,
        `<path d="${area}" fill="url(#rl-pa)"/>`, `<path class="pline" pathLength="1" d="${path}" fill="none" stroke="url(#rl-pl)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`, `<g class="pdots">${dots}</g>`)
      cols.push(`<line x1="${cx(cur)}" x2="${cx(cur)}" y1="${top}" y2="${H - bot}" stroke="var(--ac)" stroke-width="1.5" stroke-dasharray="2 3" opacity=".6"/>`)
      cols.push(`<text x="${W}" y="${top - 2}" text-anchor="end" fill="var(--mu)" font-size="9.5" font-weight="800" letter-spacing=".04em">↑ FASTER</text>`)
    } else {
      const val = (w) => (mode === 'time' ? w.s / 3600 : toU(w.m))
      const goalV = mode === 'dist' ? toU(settings.goal) : null
      const maxV = Math.max(1, ...weeks.map(val), goalV ? goalV * 1.08 : 0)
      const nice = (() => { const raw = maxV / 3; const p = Math.pow(10, Math.floor(Math.log10(raw))); const m = raw / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p })()
      const yMax = Math.ceil(maxV / nice) * nice
      const y = (v) => H - bot - (v / yMax) * (H - top - bot)
      for (let g = 0; g <= yMax + 1e-9; g += nice) {
        cols.push(`<line x1="${left}" x2="${W - right}" y1="${y(g).toFixed(1)}" y2="${y(g).toFixed(1)}" stroke="var(--grid)" stroke-width="1"/>`)
        if (g > 0 && !(goalV && Math.abs(y(g) - y(goalV)) < 14)) cols.push(`<text x="${W - right + 6}" y="${(y(g) + 4).toFixed(1)}" fill="var(--mu)" font-size="10.5" font-weight="650">${nf0.format(g)}${mode === 'time' ? 'h' : ''}</text>`)
      }
      cols.push(`<defs><linearGradient id="rl-bg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--ac2)"/><stop offset="1" stop-color="var(--ac)"/></linearGradient></defs>`)
      const bw = Math.min(22, cw * 0.62)
      weeks.forEach((w, i) => {
        const v = val(w)
        const x = left + cw * i + (cw - bw) / 2
        const yy = y(v)
        const h = Math.max(v > 0 ? 4 : 0, H - bot - yy)
        const isCur = i === cur
        const fill = isCur ? 'url(#rl-bg)' : 'color-mix(in srgb,var(--ac) 30%,var(--sf2))'
        if (v > 0) cols.push(`<rect class="bar" style="animation-delay:${i * 35}ms" x="${x.toFixed(1)}" y="${(H - bot - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(7, bw / 2).toFixed(1)}" fill="${fill}"/>`)
        else cols.push(`<rect x="${x.toFixed(1)}" y="${H - bot - 3}" width="${bw.toFixed(1)}" height="3" rx="1.5" fill="var(--grid)"/>`)
      })
      if (goalV) {
        const gy = y(goalV).toFixed(1)
        cols.push(`<line x1="${left}" x2="${W - right}" y1="${gy}" y2="${gy}" stroke="var(--good)" stroke-width="1.6" stroke-dasharray="5 4"/><text x="${W - right + 6}" y="${(+gy + 4).toFixed(1)}" fill="var(--good)" font-size="10.5" font-weight="800">goal</text>`)
      }
    }
    // x labels: every 3rd week plus the selected one
    weeks.forEach((w, i) => {
      const cx = left + cw * i + cw / 2
      const show = i === cur || ((n - 1 - i) % 3 === 0 && Math.abs(i - cur) > 1)
      if (show) cols.push(`<text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" fill="${i === cur ? 'var(--tx)' : 'var(--mu)'}" font-size="10.5" font-weight="${i === cur ? 800 : 650}">${i === n - 1 ? 'This wk' : fmtMD.format(parseKey(w.wk))}</text>`)
      cols.push(`<rect data-wi="${i}" x="${(left + cw * i).toFixed(1)}" y="0" width="${cw.toFixed(1)}" height="${H}" fill="transparent"/>`)
    })
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Weekly ${mode === 'time' ? 'time' : mode === 'pace' ? 'pace' : 'distance'}, last 12 weeks">${cols.join('')}</svg>`
  }

  function draw() {
    const compact = app.clientHeight > 0 && app.clientHeight < 440
    app.classList.toggle('compact', compact)
    const arr = list()
    const today = todayKey()
    const thisWk = weekOf(today)
    const weeksMap = weekTotals(arr)
    const cw = weeksMap.get(thisWk) || { m: 0, s: 0, n: 0 }
    // "vs last week" compares like with like: last week up to the same weekday
    const lwCut = shiftKey(today, -7)
    const lw = arr.filter((r) => weekOf(r.d) === shiftKey(thisWk, -7) && r.d <= lwCut).reduce((a, r) => ({ m: a.m + r.m }), { m: 0 })
    const wkNum = (() => { const d = parseKey(thisWk); const j = new Date(d.getFullYear(), 0, 1); return Math.ceil(((d - j) / 864e5 + j.getDay() + 1) / 7) })()
    const wkEnd = shiftKey(thisWk, 6)
    const head = `<div class="hd"><div class="t"><div class="eyebrow">${ic(I.shoe)}Run log ${arr.some((r) => r.sample) ? '<span class="xtag">Examples</span>' : `<span class="wk">· Week ${wkNum}</span>`}</div><h1>${esc(fmtMonD.format(parseKey(thisWk)))} – ${esc(parseKey(wkEnd).getMonth() === parseKey(thisWk).getMonth() ? String(parseKey(wkEnd).getDate()) : fmtMonD.format(parseKey(wkEnd)))}</h1></div>
      <div class="seg" role="group" aria-label="Units"><button type="button" data-unit="mi" class="${unit === 'mi' ? 'on' : ''}">mi</button><button type="button" data-unit="km" class="${unit === 'km' ? 'on' : ''}">km</button></div>
      <button type="button" class="add" data-act="log" aria-label="Log a run">${ic(I.plus)}</button></div>`

    if (!arr.length) {
      scroll.innerHTML = head + `<div class="empty">${emptyArt()}<h2>Every mile counts</h2><p>Log a run with just distance and time — pace, weekly volume and personal bests take care of themselves.</p>
        <div class="acts"><button type="button" class="cta" data-act="log">Log a run</button><button type="button" class="cta alt" data-act="example">Try an example</button></div></div>
        <p class="note">Your runs stay in this widget's private storage.</p>`
      return
    }

    const frac = settings.goal > 0 ? cw.m / settings.goal : 0
    const left = Math.max(0, settings.goal - cw.m)
    const delta = lw.m > 0 ? (cw.m - lw.m) / lw.m : null
    const avgP = cw.m > 0 ? cw.s / toU(cw.m) : 0
    const banner = hasSamples() ? `<div class="banner"><span>These are <b>example runs</b>. Clear them when you log your own.</span><button type="button" class="ghost" data-act="clear-ex">Clear</button></div>` : ''
    const hero = `<button type="button" class="hero" data-act="goal" aria-label="This week ${fmtDist(cw.m)} ${uLbl()}, goal ${fmtDist(settings.goal, 1)} ${uLbl()}. Tap to change the goal.">
      <div class="lap">${lapSvg(frac)}<div class="lapmid"><span class="k">This week</span><span class="v"><b data-tw="${toU(cw.m)}">${fmtDistShort(cw.m)}</b><em>${uLbl()}</em></span>
        <span class="g ${frac >= 1 ? 'hit' : ''}">${frac >= 1 ? `Goal reached · <b>${nf0.format(frac * 100)}%</b>` : `<b>${fmtDist(left, 1)}</b> ${uLbl()} to your ${nf0.format(toU(settings.goal))} ${uLbl()} goal`}</span></div></div>
      <div class="trio"><div><small>Runs</small><b>${cw.n}</b></div><div><small>Avg pace</small><b>${fmtPace(avgP)}<em>${pLbl()}</em></b></div>
        <div><small>vs last wk</small><b class="${delta == null ? '' : delta >= 0 ? 'up' : 'dn'}">${delta == null ? '–' : (delta >= 0 ? '+' : '−') + nf0.format(Math.abs(delta) * 100) + '%'}</b></div></div></button>`

    // chart: the last 12 weeks
    const weeks = []
    for (let i = 11; i >= 0; i--) { const wk = shiftKey(thisWk, -7 * i); weeks.push({ wk, ...(weeksMap.get(wk) || { m: 0, s: 0, n: 0 }) }) }
    let cur = weeks.findIndex((w) => w.wk === selWeek)
    if (cur < 0) { cur = weeks.length - 1; selWeek = null }
    const sw = weeks[cur]
    const readMain = ui.chart === 'time' ? `${fmtHm(sw.s)}` : ui.chart === 'pace' ? `${sw.n ? fmtPace(sw.s / toU(sw.m)) : '–'}<em>${pLbl()}</em>` : `${fmtDist(sw.m, 1)}<em>${uLbl()}</em>`
    const readSub = `<i>${esc(cur === weeks.length - 1 ? 'This week' : 'Week of ' + fmtMonD.format(parseKey(sw.wk)))}</i>${sw.n} run${sw.n === 1 ? '' : 's'}${ui.chart !== 'dist' && sw.n ? ' · ' + fmtDist(sw.m, 1) + ' ' + uLbl() : ''}`
    const chartCard = `<div class="card"><div class="ch"><h3>Weekly volume</h3><div class="seg" role="group" aria-label="Chart metric">
        <button type="button" data-chart="dist" class="${ui.chart === 'dist' ? 'on' : ''}">Distance</button><button type="button" data-chart="time" class="${ui.chart === 'time' ? 'on' : ''}">Time</button><button type="button" data-chart="pace" class="${ui.chart === 'pace' ? 'on' : ''}">Pace</button></div></div>
      <div class="readw"><b>${readMain}</b><span>${readSub}</span></div>
      <div class="chartbox ${animateNext ? 'anim' : ''}"></div></div>`

    // bests
    const B = bests(arr)
    const streak = weekStreak(weeksMap)
    const pbTile = (t) => {
      const b = B[t.id]
      if (!b) return `<div class="pb lock"><span class="k">${ic(t.icon)}${esc(t.label)}</span><span class="v">Run ${t.id === 'mile' ? 'a mile' : t.id === 'half' ? (unit === 'km' ? '21.1 km' : '13.1 mi') : t.label} to unlock</span></div>`
      return `<button type="button" class="pb ${freshPb.has(t.id) ? 'fresh' : ''}" data-run="${esc(b.run.id)}">${freshPb.has(t.id) ? '<span class="nw">NEW</span>' : ''}<span class="k">${ic(t.icon)}${esc(t.label === 'Half' ? 'Half marathon' : t.label)}</span><span class="v">${fmtDur(b.time)}</span><span class="s">${fmtPace(b.time / toU(t.m))}${pLbl()} · ${esc(fmtMonD.format(parseKey(b.run.d)))}</span></button>`
    }
    const lr = B.longest, bwk = B.week
    const pbs = `<div class="sec"><h3>Personal bests</h3><small>${streak ? `${ic(I.flame, 'fl14')}${streak}-week streak` : ''}</small></div>
      <div class="pbs">${TARGETS.map(pbTile).join('')}
        <button type="button" class="pb ${freshPb.has('longest') ? 'fresh' : ''}" data-run="${esc(lr.run.id)}">${freshPb.has('longest') ? '<span class="nw">NEW</span>' : ''}<span class="k">${ic(I.route)}Longest run</span><span class="v">${fmtDist(lr.run.m)}<em>${uLbl()}</em></span><span class="s">${fmtDur(lr.run.s)} · ${esc(fmtMonD.format(parseKey(lr.run.d)))}</span></button>
        <div class="pb"><span class="k">${ic(I.clock)}Biggest week</span><span class="v">${fmtDist(bwk.m, 1)}<em>${uLbl()}</em></span><span class="s">${bwk.n} runs · wk of ${esc(fmtMonD.format(parseKey(bwk.wk)))}</span></div>
      </div><p class="fine">Best efforts use each run's average pace, from runs at least that long.</p>`

    // history
    const med = medianPace(arr)
    const pbIds = new Set([...TARGETS.map((t) => B[t.id]?.run.id), lr?.run.id].filter(Boolean))
    const groups = []
    for (const r of arr) {
      const wk = weekOf(r.d)
      let g = groups[groups.length - 1]
      if (!g || g.wk !== wk) { g = { wk, items: [] }; groups.push(g) }
      g.items.push(r)
    }
    const showG = ui.all ? groups : groups.slice(0, 3)
    let rowI = 0
    const rowHtml = (r) => {
      const p = r.s / r.m
      const rel = med ? clamp((med / p - 0.8) / 0.4, 0.06, 1) : 0.5 // faster than usual → longer, hotter bar
      const col = rel > 0.62 ? 'var(--grad)' : rel > 0.4 ? 'color-mix(in srgb,var(--ac) 55%,var(--cool))' : 'var(--cool)'
      const dd = parseKey(r.d)
      const delay = Math.min(rowI++, 10) * 30
      return `<button type="button" class="row${r.sample ? ' ex' : ''}" data-run="${esc(r.id)}" style="animation-delay:${delay}ms">
        <span class="dt"><small>${esc(fmtWd.format(dd))}</small><b>${dd.getDate()}</b></span>
        <span class="mid"><span class="l1"><b>${fmtDist(r.m)}<em>${uLbl()}</em></b><span class="tg ${r.type === 'race' ? 'race' : ''}">${esc(TYPE_LBL[r.type] || 'Run')}</span>${pbIds.has(r.id) ? '<span class="tg pbt">PB</span>' : ''}${r.sample ? '<span class="tg ex">EXAMPLE</span>' : ''}</span>
          <span class="pbar"><i style="width:${(rel * 100).toFixed(0)}%;background:${col};animation-delay:${delay + 120}ms"></i></span></span>
        <span class="rt"><b>${fmtDur(r.s)}</b><small>${fmtPace(paceOf(r))}${pLbl()}</small></span></button>`
    }
    const hist = `<div class="sec"><h3>Runs</h3><small>${arr.length} logged · ${fmtDist(arr.reduce((a, r) => a + r.m, 0), 1)} ${uLbl()}</small></div>
      <div class="list">${showG.map((g) => { const t = weeksMap.get(g.wk); const lbl = g.wk === thisWk ? 'This week' : g.wk === shiftKey(thisWk, -7) ? 'Last week' : 'Week of ' + fmtMonD.format(parseKey(g.wk)); return `<div class="wh"><b>${esc(lbl)}</b><span>${fmtDist(t.m, 1)} ${uLbl()} · ${fmtHm(t.s)}</span></div>` + g.items.map(rowHtml).join('') }).join('')}
      ${groups.length > 3 ? `<button type="button" class="more ${ui.all ? 'up' : ''}" data-act="more">${ui.all ? 'Show less' : `Show all ${groups.length} weeks`}${ic(I.chev)}</button>` : ''}</div>
      <p class="note">Tap any run to edit it. Pace bars compare each run to your usual pace (${fmtPace(med * U())}${pLbl()}).</p>`

    const st = scroll.scrollTop
    scroll.innerHTML = head + banner + hero + chartCard + pbs + hist
    scroll.scrollTop = st
    drawChart(weeks, cur)
    fitTags()
    // hero animation: the lap fills, the number counts up
    const prog = $('.lap .prog'), runner = $('.lap .runner')
    const go = () => { if (prog) prog.style.strokeDashoffset = prog.dataset.to; if (runner && runner.dataset.show === '1') runner.style.opacity = 1 }
    const big = $('.lapmid .v b')
    if (animateNext && !reduced) {
      prog?.getBoundingClientRect()
      later(go, 60) // let the 0 → n transition start from a painted frame
      tweenNum(big, toU(cw.m), (v) => (v >= 10 ? nf1 : nf2).format(v))
    } else {
      if (prog) { prog.style.transition = 'none'; prog.style.strokeDashoffset = prog.dataset.to }
      if (runner && runner.dataset.show === '1') { runner.style.transition = 'none'; runner.style.opacity = 1 }
    }
    animateNext = false
    // goal-hit celebration, once per week
    if (frac >= 1 && ui.goalSeen !== thisWk && !hasSamples() && !compact) {
      setUi({ goalSeen: thisWk })
      later(() => toast(`Weekly goal reached · ${fmtDist(cw.m, 1)} ${uLbl()}`), 650)
      later(() => { const b = $('.hero')?.getBoundingClientRect(), a = app.getBoundingClientRect(); if (b) burst(b.left - a.left + b.width / 2, b.top - a.top + 60, 90) }, 700)
    }
  }
  // the EXAMPLE tag is a nice-to-have: drop it on rows where it would be clipped
  // (a PB tag or a long type name next to a double-digit distance on a narrow phone)
  function fitTags() {
    app.querySelectorAll('.row .l1').forEach((l) => { const t = l.querySelector('.tg.ex'); if (t && l.scrollWidth > l.clientWidth + 1) t.style.display = 'none' })
  }
  let lastWeeks = null, lastCur = 0
  function drawChart(weeks, cur) {
    lastWeeks = weeks; lastCur = cur
    const box = $('.chartbox')
    if (!box) return
    const W = Math.max(240, Math.round(box.clientWidth || 320))
    box.innerHTML = chartSvg(weeks, cur, W)
  }

  // ───────────────────────── sheets ─────────────────────────
  let sheetMode = null, form = null, closeT = 0
  function openSheet(mode) {
    sheetMode = mode
    clearTimeout(closeT)
    clearTimeout(toastT); toastEl.classList.remove('on'); toastAct = null
    layer.classList.add('show')
    panel.style.transform = ''
    sbody.scrollTop = 0
    layer.getBoundingClientRect()
    later(() => layer.classList.add('open'), 20)
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    sheetMode = null
    try { document.activeElement?.blur?.() } catch {}
    clearTimeout(closeT)
    closeT = setTimeout(() => {
      if (sheetMode) return
      layer.classList.remove('show'); sbody.innerHTML = ''
      if (relayout) { relayout = false; lastW = app.clientWidth; lastH = app.clientHeight; if (app.classList.contains('compact') !== (lastH > 0 && lastH < 440) && runs.size) draw() }
    }, 360)
  }
  cleanups.push(() => clearTimeout(closeT))

  function openRun(id) {
    const r = id ? runs.get(id) : null
    const sec = r ? Math.round(r.s) : 0
    form = r ? { id: r.id, d: r.d, dist: String(+toU(r.m).toFixed(2)), h: Math.floor(sec / 3600) ? String(Math.floor(sec / 3600)) : '', mm: String(Math.floor((sec % 3600) / 60)), ss: pad(sec % 60), type: r.type || 'easy', feel: r.feel || null, note: r.note || '' }
      : { id: null, d: todayKey(), dist: '', h: '', mm: '', ss: '', type: 'easy', feel: null, note: '' }
    const runDays = new Set(list().filter((x) => !r || x.id !== r.id).map((x) => x.d))
    const days = []
    for (let i = 0; i < 21; i++) days.push(shiftKey(todayKey(), -i))
    if (r && !days.includes(r.d)) days.push(r.d)
    const quick = unit === 'mi' ? [[1, '1'], [3.1, '5K'], [5, '5'], [6.2, '10K'], [13.1, 'Half']] : [[3, '3'], [5, '5K'], [8, '8'], [10, '10K'], [21.1, 'Half']]
    sbody.innerHTML = `<div class="shd"><b>${r ? 'Edit run' : 'Log a run'}</b><button type="button" class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
      <span class="lbl">When <span>${esc(dayLabel(form.d))}</span></span>
      <div class="chips" role="listbox" aria-label="Day">${days.map((k) => { const dd = parseKey(k); const n = dayDiff(k, todayKey()); return `<button type="button" class="chip ${k === form.d ? 'on' : ''} ${runDays.has(k) ? 'has' : ''}" data-day="${k}" aria-label="${esc(fmtMed.format(dd))}"><small>${n === 0 ? 'Today' : esc(fmtWd.format(dd))}</small><b>${dd.getDate()}</b></button>` }).join('')}</div>
      <div class="fields" style="margin-top:12px">
        <label class="fbox"><small>Distance</small><span class="fin"><input class="dist" inputmode="decimal" enterkeyhint="next" autocomplete="off" placeholder="0.00" value="${esc(form.dist)}" aria-label="Distance in ${uLbl()}"><em>${uLbl()}</em></span></label>
        <div class="fbox"><small>Time</small><span class="fin tin"><input class="hh" inputmode="numeric" maxlength="1" placeholder="0" value="${esc(form.h)}" aria-label="Hours"><i>:</i><input class="mm" inputmode="numeric" maxlength="2" placeholder="00" value="${esc(form.mm)}" aria-label="Minutes"><i>:</i><input class="ss" inputmode="numeric" maxlength="2" placeholder="00" value="${esc(form.ss)}" aria-label="Seconds"></span></div>
      </div>
      <div class="qds">${quick.map(([v, l]) => `<button type="button" class="qd" data-qd="${v}">${esc(l)}${/\d$/.test(l) && !/K/.test(l) ? ' ' + uLbl() : ''}</button>`).join('')}</div>
      <div class="pace"><span class="pi">${ic(I.bolt)}</span><span class="pt"><small>Pace</small><b class="pv">–</b></span><span class="pc"></span></div>
      <span class="lbl">Type</span>
      <div class="tps">${TYPES.map(([k, l]) => `<button type="button" class="tp ${form.type === k ? 'on' : ''}" data-tp="${k}">${l}</button>`).join('')}</div>
      <span class="lbl">How did it feel? <span class="fhint">${form.feel ? FEELS[form.feel - 1] : 'Optional'}</span></span>
      <div class="fls">${FEELS.map((l, i) => `<button type="button" class="fl ${form.feel === i + 1 ? 'on' : ''}" data-fl="${i + 1}" aria-label="${l}"><i style="width:${8 + i * 4}px"></i>${l}</button>`).join('')}</div>
      <span class="lbl">Note</span>
      <input class="notein" maxlength="140" placeholder="Route, weather, shoes…" value="${esc(form.note)}" enterkeyhint="done">
      <div class="serr"></div>
      <div class="sact">${r ? `<button type="button" class="del" data-s="del">${ic(I.trash)}Delete</button>` : ''}<button type="button" class="save" data-s="save">${r ? 'Save changes' : 'Save run'}</button></div>`
    openSheet('run')
    updateForm()
  }
  function readForm() {
    const dist = parseFloat(String($('.dist', sbody)?.value || '').replace(',', '.'))
    const h = parseInt($('.hh', sbody)?.value || '0', 10) || 0
    const m = parseInt($('.mm', sbody)?.value || '0', 10) || 0
    const s = parseInt($('.ss', sbody)?.value || '0', 10) || 0
    return { meters: isFinite(dist) && dist > 0 ? dist * U() : 0, secs: h * 3600 + m * 60 + s, m, s }
  }
  function updateForm() {
    if (sheetMode !== 'run') return
    const { meters, secs, m, s } = readForm()
    const pv = $('.pv', sbody), pc = $('.pc', sbody), save = $('.save', sbody), err = $('.serr', sbody)
    const dv = toU(meters)
    const di = $('.dist', sbody); if (di) { const v = di.value || di.placeholder; di.style.width = Math.max(1.4, (v.replace(/[.,]/g, '').length * 0.6) + ((v.match(/[.,]/g) || []).length * 0.3) + 0.12) + 'em' }
    sbody.querySelectorAll('.qd').forEach((b) => b.classList.toggle('on', Math.abs(+b.dataset.qd - dv) < 0.005))
    let msg = ''
    if (m > 59 && (parseInt($('.hh', sbody)?.value || '0', 10) || 0) > 0) msg = 'Minutes go up to 59'
    if (s > 59) msg = 'Seconds go up to 59'
    if (meters > 0 && secs > 0) {
      const p = secs / dv
      pv.innerHTML = `${fmtPace(p)}<em>${pLbl()}</em>`
      const perKm = secs / (meters / 1000)
      if (perKm < 150) msg = msg || "That's faster than a world record — check the time"
      else if (perKm > 1800) msg = msg || 'That pace looks very slow — check the distance'
      const others = list().filter((x) => x.id !== form.id)
      const med = medianPace(others)
      if (med && !msg) {
        const diff = Math.round((secs / meters - med) * U())
        pc.className = 'pc' + (diff < 0 ? ' f' : '')
        pc.textContent = Math.abs(diff) < 3 ? 'Right on your usual pace' : `${fmtPace(Math.abs(diff))} ${diff < 0 ? 'faster' : 'slower'} than usual`
      } else if (!msg) { pc.className = 'pc'; pc.textContent = `${fmtPace(secs / (meters / (unit === 'mi' ? 1000 : MI)))} /${unit === 'mi' ? 'km' : 'mi'}` } else pc.textContent = ''
    } else {
      pv.innerHTML = '–'
      pc.className = 'pc'
      pc.textContent = meters > 0 ? 'Add your time' : secs > 0 ? 'Add the distance' : 'Distance + time'
    }
    err.textContent = msg
    save.disabled = !(meters > 0 && secs > 0) || !!msg
  }

  async function saveRun() {
    const { meters, secs } = readForm()
    if (!(meters > 0 && secs > 0)) return
    const prev = form.id ? runs.get(form.id) : null
    const id = form.id || uid()
    const r = { id, d: form.d, m: Math.round(meters * 10) / 10, s: secs, type: form.type, feel: form.feel || null, note: String($('.notein', sbody)?.value || '').trim().slice(0, 140), at: Date.now() }
    const before = bests(list().filter((x) => x.id !== id && !x.sample))
    const wkBefore = (weekTotals(list().filter((x) => x.id !== id)).get(weekOf(todayKey())) || { m: 0 }).m
    runs.set(id, r)
    const btn = $('.save', sbody); if (btn) btn.disabled = true
    const ok = await put('run:' + id, r)
    if (!ok) {
      if (prev) runs.set(id, prev); else runs.delete(id)
      if (btn) btn.disabled = false
      const err = $('.serr', sbody); if (err) err.textContent = "Couldn't save — check your connection and try again"
      return
    }
    // celebrate fresh bests (real runs only)
    const after = bests(list().filter((x) => !x.sample))
    freshPb = new Set()
    const names = []
    for (const t of TARGETS) {
      const a = after[t.id], b = before[t.id]
      if (a && a.run.id === id && (!b || a.time < b.time - 0.5)) { freshPb.add(t.id); names.push(t.label === 'Half' ? 'half marathon' : t.label) }
    }
    if (after.longest?.run.id === id && (!before.longest || r.m > before.longest.run.m + 1) && list().filter((x) => !x.sample).length > 1) { freshPb.add('longest'); names.push('longest run') }
    const wkAfter = (weekTotals(list()).get(weekOf(todayKey())) || { m: 0 }).m
    const goalHit = wkBefore < settings.goal && wkAfter >= settings.goal
    if (wkAfter >= settings.goal) setUi({ goalSeen: weekOf(todayKey()) })
    closeSheet()
    animateNext = true
    draw()
    const a = app.getBoundingClientRect()
    const realCount = list().filter((x) => !x.sample).length
    if (names.length && realCount === 1 && !prev) {
      toast('First run logged — your bests start here')
      later(() => burst(a.width / 2, a.height * 0.42, 80), 250)
    } else if (names.length) {
      const fastest = TARGETS.filter((t) => freshPb.has(t.id)).pop()
      toast(fastest ? `New ${fastest.label === 'Half' ? 'half marathon' : fastest.label} best · ${fmtDur(after[fastest.id].time)}` : `New ${names[0]}!`)
      later(() => burst(a.width / 2, a.height * 0.42, 110), 250)
    } else if (goalHit) {
      toast('Weekly goal reached — nice work')
      later(() => burst(a.width / 2, 200, 90), 250)
    } else toast(prev ? 'Run updated' : `Run saved · ${fmtDist(r.m)} ${uLbl()} at ${fmtPace(paceOf(r))}${pLbl()}`)
    later(() => { if (freshPb.size) { freshPb = new Set(); app.querySelectorAll('.pb.fresh').forEach((el) => el.classList.remove('fresh')); app.querySelectorAll('.pb .nw').forEach((el) => el.remove()) } }, 9000)
  }
  async function deleteRun() {
    const r = runs.get(form?.id)
    if (!r) return
    runs.delete(r.id)
    const ok = await del('run:' + r.id)
    if (!ok) { runs.set(r.id, r); const err = $('.serr', sbody); if (err) err.textContent = "Couldn't delete — try again"; return }
    closeSheet(); draw()
    toast('Run deleted', async () => { runs.set(r.id, r); draw(); if (!(await put('run:' + r.id, r))) { runs.delete(r.id); draw(); toast("Couldn't restore the run") } })
  }

  let goalDraft = 0
  function openGoal() {
    goalDraft = Math.max(1, Math.round(toU(settings.goal)))
    const presets = unit === 'mi' ? [10, 15, 20, 25, 30, 40] : [15, 20, 30, 40, 50, 60]
    sbody.innerHTML = `<div class="shd"><b>Weekly goal</b><button type="button" class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
      <div class="gbig"><button type="button" class="nb" data-g="-1" aria-label="Less">${ic(I.minus)}</button><div class="gval"><b class="gv">${goalDraft}</b><em>${unit === 'mi' ? 'miles' : 'kilometers'} a week</em></div><button type="button" class="nb" data-g="1" aria-label="More">${ic(I.plus)}</button></div>
      <div class="gps">${presets.map((p) => `<button type="button" class="gp ${p === goalDraft ? 'on' : ''}" data-gp="${p}">${p}</button>`).join('')}</div>
      <p class="ghint gh"></p>
      <div class="sact"><button type="button" class="save" data-s="goal">Set goal</button></div>`
    openSheet('goal')
    updateGoal()
  }
  function updateGoal() {
    const gv = $('.gv', sbody); if (gv) gv.textContent = goalDraft
    sbody.querySelectorAll('.gp').forEach((b) => b.classList.toggle('on', +b.dataset.gp === goalDraft))
    const weeks = weekTotals(list())
    const thisWk = weekOf(todayKey())
    const recent = []
    for (let i = 1; i <= 4; i++) recent.push((weeks.get(shiftKey(thisWk, -7 * i)) || { m: 0 }).m)
    const avg = recent.reduce((a, b) => a + b, 0) / 4
    const gh = $('.gh', sbody)
    if (gh) gh.textContent = avg > 0 ? `You've averaged ${fmtDist(avg, 1)} ${uLbl()} a week over the last 4 weeks.` : 'Pick a goal you can hit most weeks.'
  }
  async function saveGoal() {
    const prev = settings.goal
    settings = { ...settings, goal: goalDraft * U() }
    closeSheet(); animateNext = true; draw()
    if (!(await put('settings', settings))) { settings = { ...settings, goal: prev }; draw(); toast("Couldn't save the goal") }
    else toast(`Goal set · ${goalDraft} ${uLbl()} a week`)
  }

  // swipe down to dismiss
  let drag = null
  const onDown = (e) => {
    if (!sheetMode) return
    const inHead = e.target.closest('.grab, .shd')
    if (!inHead || e.target.closest('button')) return
    drag = { y: e.clientY, dy: 0, id: e.pointerId, t: performance.now() }
    panel.classList.add('drag')
    try { panel.setPointerCapture(e.pointerId) } catch {}
  }
  const onMove = (e) => {
    if (!drag || e.pointerId !== drag.id) return
    drag.dy = Math.max(0, e.clientY - drag.y)
    panel.style.transform = `translateY(${drag.dy}px)`
  }
  const onUp = (e) => {
    if (!drag || e.pointerId !== drag.id) return
    panel.classList.remove('drag')
    const v = drag.dy / Math.max(1, performance.now() - drag.t)
    const shut = drag.dy > 110 || (drag.dy > 40 && v > 0.6)
    drag = null
    if (shut) closeSheet(); else panel.style.transform = ''
  }
  panel.addEventListener('pointerdown', onDown)
  panel.addEventListener('pointermove', onMove)
  panel.addEventListener('pointerup', onUp)
  panel.addEventListener('pointercancel', onUp)

  // ───────────────────────── events ─────────────────────────
  async function clearExamples() {
    const ex = [...runs.values()].filter((r) => r.sample)
    ex.forEach((r) => runs.delete(r.id))
    selWeek = null; animateNext = true; draw()
    const ok = (await Promise.all(ex.map((r) => del('run:' + r.id)))).every(Boolean)
    if (!ok) { toast("Couldn't clear every example — try again"); return load() }
    toast('Examples cleared', async () => { ex.forEach((r) => runs.set(r.id, r)); animateNext = true; draw(); await Promise.all(ex.map((r) => put('run:' + r.id, r))) })
  }
  async function setUnit(u) {
    if (u === unit) return
    unit = u
    settings = { ...settings, unit: u }
    animateNext = true
    draw()
    if (!(await put('settings', settings))) toast("Couldn't save the unit")
  }

  scroll.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act],[data-unit],[data-chart],[data-run],[data-wi]')
    if (!t) return
    if (t.dataset.wi != null) {
      if (!lastWeeks) return
      const i = +t.dataset.wi
      selWeek = lastWeeks[i]?.wk || null
      if (i === lastWeeks.length - 1) selWeek = null
      draw()
      return
    }
    if (t.dataset.unit) return setUnit(t.dataset.unit)
    if (t.dataset.chart) { setUi({ chart: t.dataset.chart }); animateNext = true; draw(); return }
    if (t.dataset.run) return openRun(t.dataset.run)
    const a = t.dataset.act
    if (a === 'log') openRun(null)
    else if (a === 'goal') openGoal()
    else if (a === 'clear-ex') clearExamples()
    else if (a === 'example') { await addSamples(); animateNext = true; draw(); toast('Example runs added — clear them anytime') }
    else if (a === 'more') { setUi({ all: !ui.all }); draw() }
    else if (a === 'retry') { scroll.innerHTML = `<div class="sk" style="height:250px;margin-top:40px;border-radius:26px"></div>`; load() }
  })

  sbody.addEventListener('click', (e) => {
    const t = e.target.closest('button')
    if (!t) return
    if (t.dataset.s === 'close') return closeSheet()
    if (t.dataset.s === 'save') return saveRun()
    if (t.dataset.s === 'del') return deleteRun()
    if (t.dataset.s === 'goal') return saveGoal()
    if (t.dataset.day) {
      form.d = t.dataset.day
      sbody.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === t))
      const l = sbody.querySelector('.lbl span'); if (l) l.textContent = dayLabel(form.d)
      return
    }
    if (t.dataset.qd) { const i = $('.dist', sbody); i.value = t.dataset.qd; updateForm(); if (!$('.mm', sbody).value) $('.mm', sbody).focus(); return }
    if (t.dataset.tp) { form.type = t.dataset.tp; sbody.querySelectorAll('.tp').forEach((c) => c.classList.toggle('on', c === t)); return }
    if (t.dataset.fl) {
      const v = +t.dataset.fl
      form.feel = form.feel === v ? null : v
      sbody.querySelectorAll('.fl').forEach((c) => c.classList.toggle('on', +c.dataset.fl === form.feel))
      const fh = $('.fhint', sbody); if (fh) fh.textContent = form.feel ? FEELS[form.feel - 1] : 'Optional'
      return
    }
    if (t.dataset.g) { goalDraft = clamp(goalDraft + +t.dataset.g, 1, unit === 'mi' ? 200 : 320); updateGoal(); return }
    if (t.dataset.gp) { goalDraft = +t.dataset.gp; updateGoal() }
  })
  sbody.addEventListener('input', (e) => {
    const el = e.target
    if (el.matches('.hh,.mm,.ss')) {
      el.value = el.value.replace(/\D/g, '').slice(0, el.classList.contains('hh') ? 1 : 2)
      if (el.value.length === (el.classList.contains('hh') ? 1 : 2)) { const nx = el.classList.contains('hh') ? $('.mm', sbody) : el.classList.contains('mm') ? $('.ss', sbody) : null; if (nx && document.activeElement === el) nx.focus() }
    }
    if (el.matches('.dist')) el.value = el.value.replace(/[^\d.,]/g, '').slice(0, 6)
    updateForm()
  })
  sbody.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); if (sheetMode === 'run' && !$('.save', sbody)?.disabled) saveRun(); else e.target.blur() } })
  $('.scrim').addEventListener('click', closeSheet)

  // theme + size + lifecycle
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); if (lastWeeks) drawChart(lastWeeks, lastCur) })
  if (typeof offTheme === 'function') cleanups.push(offTheme)
  let roT = 0, lastW = 0, lastH = 0, relayout = false
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
    clearTimeout(roT)
    roT = setTimeout(() => {
      const w = app.clientWidth, h = app.clientHeight
      if (Math.abs(w - lastW) < 2 && Math.abs(h - lastH) < 2) return
      // the on-screen keyboard shrinks the WebView while the log sheet is open: don't flip
      // to the compact card layout under it — re-check once the sheet has closed
      if (sheetMode) { relayout = true; return }
      const wasCompact = app.classList.contains('compact')
      lastW = w; lastH = h
      if (wasCompact !== (h > 0 && h < 440) && runs.size) draw()
      else if (lastWeeks) { drawChart(lastWeeks, lastCur); fitTags() }
      if (!parts.length) fxc.width = 0
    }, 120)
  }) : null
  ro?.observe(app)
  cleanups.push(() => { ro?.disconnect(); clearTimeout(roT) })
  const offPause = ctx.onPause?.(() => { cancelAnimationFrame(raf); raf = 0 })
  const offResume = ctx.onResume?.(() => kick())
  if (typeof offPause === 'function') cleanups.push(offPause)
  if (typeof offResume === 'function') cleanups.push(offResume)
  cleanups.push(() => { panel.removeEventListener('pointerdown', onDown); panel.removeEventListener('pointermove', onMove); panel.removeEventListener('pointerup', onUp); panel.removeEventListener('pointercancel', onUp) })

  try { await load() } catch (e) { showError(e) }
}
