// nexow:mobile-ready
// Pills — your medications split into Morning and Evening, checked off with one tap, shown
// in a weekly pill-organizer (7 days x AM/PM compartments) with a day streak and 30-day
// adherence. Not medical advice: it only records what the user says they took.
//
// STORAGE (ctx.store)
//   med:<id>          -> { id, name, dose, color, slots: ['am'|'pm'], note, created: 'YYYY-MM-DD',
//                          ended?: 'YYYY-MM-DD', sample? }   one key per medication
//   log:<YYYY-MM-DD>  -> { d, taken: { '<medId>:am': ms, '<medId>:pm': ms }, sample? }   one key per day
//   meta              -> { seeded: true }   the example set is only ever added once
// Removing a medication sets `ended` (from that day on it is no longer scheduled) so past
// days keep their real history; example meds are deleted outright by "Clear examples".
// ctx.state (UI only): sel = selected day key in this week.
// Days are LOCAL calendar days (getFullYear/getMonth/getDate).

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('px')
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
  // Signature accent: pharmacy-cross chartreuse, with sunrise amber (AM) and dusk violet (PM).
  let dark = false
  let P = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#b6e35a' : '#4f8a10'
    const bg = dark ? mix(bg0, '#1c2a06', 0.22) : mix(bg0, '#eef5df', 0.75)
    const am = dark ? '#ffbe3d' : '#e08a00'
    const pm = dark ? '#a594ff' : '#6a51d8'
    P = { bg, tx, ac, am, pm, sf: dark ? mix(bg, '#ffffff', 0.055) : '#ffffff' }
    const v = {
      '--bg': bg, '--sf': P.sf, '--tx': tx, '--ac': ac, '--am': am, '--pm': pm,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', '#5c7a24', 0.07),
      '--mu': mix(tx, bg, 0.46),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#2f4a0a', 0.1),
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.14),
      '--ac-ink': dark ? '#172300' : '#ffffff',
      '--ac2': dark ? '#e3f78a' : '#86c22a',
      '--am-soft': dark ? mix(bg, am, 0.2) : mix('#ffffff', am, 0.13),
      '--pm-soft': dark ? mix(bg, pm, 0.22) : mix('#ffffff', pm, 0.11),
      '--capdim': dark ? '.72' : '.55',
      '--partop': dark ? '.5' : '.35',
      '--segon': dark ? mix(bg, '#ffffff', 0.17) : '#ffffff',
      '--miss': dark ? '#f2856f' : '#d2553b',
      '--del': dark ? '#f87171' : '#dc2626',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(40,60,10,.05), 0 10px 28px rgba(40,60,10,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--toast': dark ? '#26301a' : '#1a220f',
      '--scrim': dark ? 'rgba(0,0,0,.55)' : 'rgba(20,30,5,.32)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1) }
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayD = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()) }
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtNarrow = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const plural = (n, one, many) => `${nf0.format(n)} ${n === 1 ? one : many}`
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    flame: '<path d="M12 3c.5 3-2.5 4.6-2.5 8a2.5 2.5 0 0 0 5 0c0-1-.4-1.8-.9-2.6 2.4 1.2 4.4 3.6 4.4 6.6a6 6 0 0 1-12 0c0-5 4.5-7.6 6-12z"/>',
    cross: '<path d="M9 3.5h6v5.5h5.5v6H15v5.5H9V15H3.5V9H9z"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>'
  }
  const SWATCH = ['#e9a43b', '#ef6a4c', '#e5508a', '#8b6cf0', '#3d9be9', '#2fb78a', '#9aa5b1']
  const SWATCH_NAME = ['Amber', 'Coral', 'Pink', 'Violet', 'Blue', 'Green', 'Gray']
  const NOTES = ['With food', 'Empty stomach', 'Before bed', 'With water']
  // two-tone capsule; the left half carries the med's color
  const capsule = (col, cls = '') => `<svg class="cap ${cls}" viewBox="0 0 40 40" aria-hidden="true"><g transform="rotate(-38 20 20)"><path d="M20 12H13a8 8 0 0 0 0 16h7z" fill="${col}"/><path d="M20 12h7a8 8 0 0 1 0 16h-7z" fill="${mix(col, '#ffffff', 0.72)}"/><path d="M11 16.2a4 4 0 0 1 4-1.6" stroke="#ffffff" stroke-opacity=".7" stroke-width="2" stroke-linecap="round" fill="none"/><path d="M20 12v16" stroke="${mix(col, '#000000', 0.18)}" stroke-opacity=".35" stroke-width="1"/></g></svg>`

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'px-app'
  app.innerHTML = `
<style>
#root.px{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.px>#px-app{overflow:hidden!important;min-height:0}
#px-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#px-app *{box-sizing:border-box}
#px-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s ease}
#px-app button:active{transform:scale(.96)}
#px-app svg{max-height:none!important;max-width:none!important}
#px-app .ic{width:20px;height:20px;flex:none}
#px-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#px-app .card{background:var(--sf);border:var(--border);border-radius:24px;box-shadow:var(--shadow)}
/* header */
#px-app .hd{display:flex;align-items:center;gap:10px;padding:4px 2px 0}
#px-app .hd .t{flex:1;min-width:0}
#px-app .eyebrow{font-size:13px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#px-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.025em;white-space:nowrap;display:flex;align-items:center;gap:8px}
#px-app h1 .ic{width:24px;height:24px;color:var(--ac);fill:var(--ac-soft)}
#px-app .ib{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--ac);color:var(--ac-ink);flex:none;box-shadow:var(--shadow)}
#px-app .ib.soft{background:var(--sf2);color:var(--mu);box-shadow:none}
#px-app .streak{display:flex;align-items:center;gap:5px;height:34px;padding:0 12px 0 9px;border-radius:17px;background:var(--ac-soft);color:var(--ac);font-weight:800;font-size:14px;white-space:nowrap;flex:none}
#px-app .streak .ic{width:17px;height:17px}
#px-app .streak.off{background:var(--sf2);color:var(--mu)}
/* banner */
#px-app .banner{display:flex;align-items:center;gap:10px;margin:14px 0 0;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600;animation:px-in .4s both}
#px-app .banner span{flex:1;min-width:0;line-height:1.3}
#px-app .banner button{height:34px;padding:0 14px;border-radius:17px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none}
/* hero + organizer */
#px-app .hero{margin-top:14px;padding:16px 14px 14px}
#px-app .sum{display:flex;align-items:flex-end;gap:12px;padding:0 4px}
#px-app .sum .big{font-size:52px;font-weight:800;letter-spacing:-.045em;line-height:.9}
#px-app .sum .big small{font-size:26px;color:var(--mu);font-weight:750;letter-spacing:-.02em}
#px-app .sum .lbl2{flex:1;min-width:0;padding-bottom:3px}
#px-app .sum .lbl2 b{display:block;font-size:15px;font-weight:750}
#px-app .sum .lbl2 span{display:block;font-size:13px;color:var(--mu);font-weight:600;margin-top:1px}
#px-app .sum .lbl2 span.ok{color:var(--ac)}
#px-app .bar{height:8px;border-radius:4px;background:var(--sf2);margin:12px 4px 0;overflow:hidden}
#px-app .bar i{display:block;height:100%;border-radius:4px;background:linear-gradient(90deg,var(--ac2),var(--ac));transition:width .6s cubic-bezier(.2,.8,.2,1)}
#px-app .org{display:grid;grid-template-columns:22px repeat(7,minmax(0,1fr));gap:6px 5px;margin-top:16px;padding:10px 8px 10px 6px;border-radius:20px;background:var(--sf2);position:relative}
#px-app .org .rl{display:grid;place-items:center;color:var(--mu)}
#px-app .org .rl.am{color:var(--am)}
#px-app .org .rl.pm{color:var(--pm)}
#px-app .org .rl .ic{width:17px;height:17px}
#px-app .org .dh{display:flex;flex-direction:column;align-items:center;gap:1px;font-size:11px;font-weight:750;color:var(--mu);line-height:1.1;padding:2px 0 3px;border-radius:10px}
#px-app .org .dh b{font-size:14px;color:var(--tx);font-weight:800}
#px-app .org .dh.fut b{color:var(--mu)}
#px-app .org .dh.today{background:var(--ac);color:var(--ac-ink)}
#px-app .org .dh.today b{color:var(--ac-ink)}
#px-app .org .dh.sel:not(.today){box-shadow:inset 0 0 0 2px var(--ac)}
#px-app .cell{position:relative;height:42px;border-radius:12px;background:var(--sf);display:grid;place-items:center;overflow:hidden;font-size:11px!important;font-weight:800;color:var(--mu);min-height:0!important;width:100%}
#px-app .cell::after{content:"";position:absolute;inset:0;border-radius:12px;box-shadow:inset 0 -2px 0 rgba(0,0,0,.05)}
#px-app .cell .fill{position:absolute;left:0;right:0;bottom:0;height:var(--f,0%);transition:height .5s cubic-bezier(.2,.8,.2,1)}
#px-app .cell.am .fill{background:var(--am)}
#px-app .cell.pm .fill{background:var(--pm)}
#px-app .cell.part .fill{opacity:var(--partop)}
#px-app .cell.part span{color:var(--tx)}
#px-app .cell span{position:relative;z-index:1}
#px-app .cell .ic{position:relative;z-index:1;width:19px;height:19px;color:#ffffff;stroke-width:3}
#px-app .cell.full{animation:px-pop .45s cubic-bezier(.3,1.5,.5,1) both}
#px-app .cell.miss{background:transparent;box-shadow:inset 0 0 0 1.5px var(--hair)}
#px-app .cell.miss::after,#px-app .cell.none::after,#px-app .cell.fut::after{display:none}
#px-app .cell.miss span{width:8px;height:8px;border-radius:4px;background:var(--miss)}
#px-app .cell.fut{background:repeating-linear-gradient(135deg,var(--sf) 0 6px,transparent 6px 10px);opacity:.55}
#px-app .cell.none{background:transparent;box-shadow:inset 0 0 0 1px var(--hair);opacity:.5}
#px-app .cell.open{box-shadow:inset 0 0 0 2px var(--hair)}
#px-app .cell.sel{box-shadow:inset 0 0 0 2px var(--ac)}
#px-app .orgx{display:flex;justify-content:center;gap:14px;margin-top:10px;font-size:12px;font-weight:650;color:var(--mu);flex-wrap:wrap}
#px-app .orgx i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
/* day switcher */
#px-app .dbar{display:flex;align-items:center;gap:10px;margin:18px 0 -6px;padding:8px 8px 8px 14px;border-radius:18px;background:var(--sf2);font-size:14px;font-weight:700;animation:px-in .3s both}
#px-app .dbar span{flex:1;min-width:0}
#px-app .dbar button{height:34px;padding:0 12px 0 8px;border-radius:17px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;display:flex;align-items:center;gap:4px}
#px-app .dbar .ic{width:16px;height:16px}
/* slot lists */
#px-app .sec{display:flex;align-items:center;justify-content:space-between;margin:22px 4px 10px;gap:10px}
#px-app .sec h2{margin:0;font-size:19px;font-weight:800;letter-spacing:-.01em;white-space:nowrap;display:flex;align-items:center;gap:8px}
#px-app .sec h2 .ic{width:20px;height:20px}
#px-app .sec.am h2 .ic{color:var(--am)}
#px-app .sec.pm h2 .ic{color:var(--pm)}
#px-app .sec h2 em{font-style:normal;font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:3px 8px;border-radius:8px;background:var(--ac-soft);color:var(--ac)}
#px-app .sec .all{height:34px;padding:0 13px;border-radius:17px;font-size:13.5px!important;font-weight:750;color:var(--ac);background:var(--ac-soft)}
#px-app .sec .cnt{font-size:13.5px;color:var(--mu);font-weight:650;white-space:nowrap}
#px-app .sec .cnt.ok{color:var(--ac)}
#px-app .list{list-style:none;margin:0;padding:4px 0}
#px-app .dose{display:flex;align-items:center;gap:4px;min-height:64px;padding:0 10px 0 6px;position:relative}
#px-app .dose+.dose{border-top:1px solid var(--hair)}
#px-app .stag .dose{animation:px-in .38s both}
#px-app .dose .body{flex:1;min-width:0;display:flex;align-items:center;gap:10px;text-align:left;padding:8px 4px;border-radius:16px;min-height:56px;white-space:normal}
#px-app .dose .cap{width:40px;height:40px;flex:none;transition:transform .3s cubic-bezier(.3,1.5,.5,1),opacity .3s}
#px-app .dose .tx{flex:1;min-width:0}
#px-app .dose .tx b{display:block;font-size:16px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:color .3s}
#px-app .dose .tx small{display:block;font-size:13px;color:var(--mu);font-weight:600;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#px-app .dose .tx small .when{color:var(--ac);font-weight:700}
#px-app .dose .tag{font-size:10.5px;font-weight:800;color:var(--ac);background:var(--ac-soft);border-radius:7px;padding:2px 6px;margin-left:6px;vertical-align:2px;letter-spacing:.02em}
#px-app .chk{position:relative;width:46px;height:46px;border-radius:23px;display:grid;place-items:center;flex:none;box-shadow:inset 0 0 0 2.5px var(--hair);color:transparent;transition:background .25s,box-shadow .25s,transform .14s}
#px-app .chk .ic{width:22px;height:22px;stroke-width:3}
#px-app .dose.on .chk{background:var(--ac);box-shadow:none;color:var(--ac-ink)}
#px-app .dose.on .cap{opacity:var(--capdim);transform:scale(.88) rotate(-12deg)}
#px-app .dose.on .tx b{color:var(--mu)}
#px-app .dose.pop .chk{animation:px-chk .5s cubic-bezier(.3,1.6,.5,1)}
#px-app .dose.pop .chk::before{content:"";position:absolute;width:46px;height:46px;border-radius:50%;box-shadow:0 0 0 0 var(--ac);animation:px-ring .55s ease-out}
#px-app .slotempty{padding:16px 14px;font-size:14px;color:var(--mu);font-weight:600;text-align:center}
/* empty state */
#px-app .empty{margin-top:16px;padding:26px 20px 22px;text-align:center;display:flex;flex-direction:column;align-items:center}
#px-app .empty .caps{position:relative;width:150px;height:96px;margin-bottom:6px}
#px-app .empty .caps .cap{position:absolute;width:62px;height:62px}
#px-app .empty b{font-size:20px;font-weight:800;letter-spacing:-.01em}
#px-app .empty p{margin:6px 0 18px;color:var(--mu);font-size:14.5px;line-height:1.45;max-width:290px}
#px-app .pbtn{height:52px;padding:0 24px;border-radius:26px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16px!important;display:inline-flex;align-items:center;justify-content:center;gap:8px;width:100%}
#px-app .sbtn{height:46px;margin-top:8px;padding:0 20px;border-radius:23px;color:var(--ac);font-weight:750;font-size:15px!important;width:100%}
/* stats */
#px-app .stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
#px-app .st{padding:12px 12px 11px;border-radius:20px;min-width:0}
#px-app .st b{display:block;font-size:24px;font-weight:800;letter-spacing:-.03em;white-space:nowrap}
#px-app .st b small{font-size:15px;font-weight:750;color:var(--mu);margin-left:1px}
#px-app .st span{display:block;font-size:12px;font-weight:700;color:var(--mu);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#px-app .meds{display:flex;gap:8px;overflow-x:auto;padding:2px 16px 6px;margin:0 -16px;scrollbar-width:none;overscroll-behavior-x:contain;width:auto;max-width:none!important}
#px-app .meds::-webkit-scrollbar{display:none}
#px-app .mchip{display:flex;align-items:center;gap:6px;height:40px;padding:0 13px 0 6px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:13.5px!important;font-weight:700;flex:none}
#px-app .mchip .cap{width:28px;height:28px}
#px-app .mchip.add{color:var(--ac);padding:0 14px 0 10px}
#px-app .mchip.add .ic{width:17px;height:17px}
#px-app .foot{margin:18px 8px 0;font-size:12px;color:var(--mu);text-align:center;line-height:1.45}
/* skeleton + error */
#px-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:px-sh 1.3s linear infinite;border-radius:12px}
#px-app .err{margin:40px 8px;padding:26px 20px;text-align:center;display:flex;flex-direction:column;align-items:center}
#px-app .err b{display:block;font-size:18px;font-weight:800;margin:10px 0 6px}
#px-app .err p{margin:0 0 16px;color:var(--mu);font-size:14px}
#px-app .err .ic{width:34px;height:34px;color:var(--ac)}
#px-app .err .pbtn{width:auto}
/* sheet */
#px-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #px-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#px-app .layer.show{display:block}
#px-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#px-app .layer.open .scrim{opacity:1}
#px-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:92%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#px-app .layer.open .panel{transform:translateY(0)}
#px-app .panel.drag{transition:none}
#px-app .grab{height:26px;display:grid;place-items:center;touch-action:none;flex:none}
#px-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#px-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain}
#px-app .shd{display:flex;align-items:center;gap:12px;margin-bottom:4px;touch-action:none}
#px-app .shd .cap{width:44px;height:44px;flex:none}
#px-app .shd b{flex:1;font-size:20px;font-weight:800}
#px-app .lbl{margin:16px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#px-app input.in{display:block;width:100%;height:50px;padding:0 14px;border-radius:15px;border:1.5px solid var(--hair);background:var(--sf2);color:var(--tx);font:inherit;font-size:16px!important;font-weight:600;outline:none;user-select:text;-webkit-user-select:text}
#px-app input.in:focus{border-color:var(--ac)}
#px-app input.in::placeholder{color:var(--mu);font-weight:500}
#px-app .row2{display:grid;grid-template-columns:1fr;gap:8px}
#px-app .sw{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;justify-items:center}
#px-app .sw button{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;box-shadow:inset 0 0 0 2px transparent}
#px-app .sw button i{display:block;width:28px;height:28px;border-radius:14px}
#px-app .sw button.on{box-shadow:inset 0 0 0 2.5px var(--tx)}
#px-app .segc{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:6px;padding:4px;border-radius:16px;background:var(--sf2)}
#px-app .segc button{height:42px;border-radius:12px;font-size:14px!important;font-weight:700;color:var(--mu);display:flex;align-items:center;justify-content:center;gap:6px}
#px-app .segc button .ic{width:17px;height:17px}
#px-app .segc button.on{background:var(--segon);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#px-app .chips{display:flex;gap:7px;flex-wrap:wrap}
#px-app .chips button{height:36px;padding:0 13px;border-radius:18px;background:var(--sf2);color:var(--mu);font-size:13.5px!important;font-weight:700}
#px-app .chips button.on{background:var(--ac-soft);color:var(--ac);box-shadow:inset 0 0 0 1.5px var(--ac)}
#px-app .sact{display:flex;gap:10px;margin-top:22px}
#px-app .sact .del{height:50px;padding:0 16px;border-radius:25px;color:var(--del);background:rgba(220,38,38,.1);font-weight:750;display:flex;align-items:center;gap:6px}
#px-app .sact .del .ic{width:18px;height:18px}
#px-app .sact .save{flex:1;height:50px;border-radius:25px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16px!important}
#px-app .sact .save[disabled]{opacity:.4}
#px-app .sinfo{margin-top:12px;font-size:12.5px;color:var(--mu);text-align:center;line-height:1.4}
/* toast + fx */
#px-app .toast{position:absolute;left:50%;bottom:max(24px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:var(--toast);color:#fff;border:var(--border);font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#px-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#px-app .toast.nobtn{padding-right:16px}
#px-app .toast.nobtn button{display:none}
#px-app .toast span{overflow:hidden;text-overflow:ellipsis}
#px-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#d4f58a;font-weight:750}
#px-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#px-app.compact .scroll{padding:12px 12px 10px;overflow:hidden}
#px-app .cmp{display:flex;flex-direction:column;gap:10px;height:100%}
#px-app .cmp .ch{display:flex;align-items:center;gap:10px}
#px-app .cmp .ch .t{flex:1;min-width:0}
#px-app .cmp .ch .eyebrow{font-size:11.5px}
#px-app .cmp .ch .big{font-size:24px;font-weight:800;letter-spacing:-.025em;white-space:nowrap}
#px-app .cmp .ch .big small{font-size:15px;color:var(--mu);font-weight:700}
#px-app .tiles{display:grid;grid-template-columns:1fr 1fr;gap:8px;flex:1;min-height:0}
#px-app .tile{padding:12px;border-radius:20px;display:flex;flex-direction:column;gap:6px;min-width:0}
#px-app .tile .th{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:750}
#px-app .tile.am .th .ic{color:var(--am);width:17px;height:17px}
#px-app .tile.pm .th .ic{color:var(--pm);width:17px;height:17px}
#px-app .tile .th span{margin-left:auto;color:var(--mu);font-weight:700}
#px-app .tile .tb{height:6px;border-radius:3px;background:var(--sf2);overflow:hidden}
#px-app .tile.am .tb i{display:block;height:100%;background:var(--am);border-radius:3px}
#px-app .tile.pm .tb i{display:block;height:100%;background:var(--pm);border-radius:3px}
#px-app .tile .tcaps{flex:1;display:flex;flex-wrap:wrap;gap:0;min-height:34px;align-content:center;align-items:center;margin-left:-3px}
#px-app .tile .tcaps .cap{width:34px;height:34px}
#px-app .tile .tcaps .cap.done{opacity:.4}
#px-app .tile button{margin-top:auto;height:40px;border-radius:20px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:14px!important}
#px-app .tile button.done{background:var(--ac-soft);color:var(--ac)}
#px-app .wk{display:grid;grid-template-columns:repeat(7,1fr);gap:5px}
#px-app .wk div{display:flex;flex-direction:column;align-items:center;gap:3px;font-size:10.5px;font-weight:750;color:var(--mu)}
#px-app .wk div.today{color:var(--ac)}
#px-app .wk i{display:block;width:100%;height:7px;border-radius:4px;background:var(--sf2)}
#px-app .wk i.f.am{background:var(--am)}
#px-app .wk i.f.pm{background:var(--pm)}
#px-app .wk i.p{opacity:.6}
#px-app .wk i.m{background:var(--miss);opacity:.45}
@keyframes px-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes px-pop{0%{transform:scale(.7)}60%{transform:scale(1.1)}100%{transform:scale(1)}}
@keyframes px-chk{0%{transform:scale(.6)}55%{transform:scale(1.18)}100%{transform:scale(1)}}
@keyframes px-ring{from{box-shadow:0 0 0 0 var(--ac);opacity:.6}to{box-shadow:0 0 0 14px var(--ac);opacity:0}}
@keyframes px-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){#px-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<canvas class="fx" aria-hidden="true"></canvas>
<div class="layer" role="dialog" aria-modal="true" aria-label="Medication"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const toastEl = app.querySelector('.toast')
  const fx = app.querySelector('canvas.fx')

  let compact = false
  const sizeCheck = () => {
    const c = app.clientHeight > 0 && app.clientHeight < 560
    if (c !== compact) { compact = c; app.classList.toggle('compact', c); if (loaded) renderAll() }
  }

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:150px;height:12px;border-radius:6px"></div><div class="sk" style="width:110px;height:34px;border-radius:10px;margin-top:8px"></div></div><div class="sk" style="width:44px;height:44px;border-radius:50%"></div></div>
<div class="card hero"><div class="sk" style="width:60%;height:44px"></div><div class="sk" style="height:8px;margin-top:14px"></div><div class="sk" style="height:132px;margin-top:16px;border-radius:20px"></div></div>
<div class="sk" style="height:20px;width:120px;margin-top:24px"></div>
<div class="sk" style="height:140px;margin-top:12px;border-radius:24px"></div>`

  // ───────────────────────── state ─────────────────────────
  const meds = new Map() // id -> med
  const logs = new Map() // 'YYYY-MM-DD' -> { d, taken: {}, sample? }
  let loaded = false
  let todayKey = keyOf(todayD())
  let sel = typeof ctx.state?.sel === 'string' ? ctx.state.sel : null
  let stagger = true
  const SLOTS = ['am', 'pm']
  const SLOT_NAME = { am: 'Morning', pm: 'Evening' }
  const SLOT_HOUR = { am: 8, pm: 20 }

  const activeOn = (m, k) => m.created <= k && (!m.ended || m.ended > k)
  const medsOrdered = () => [...meds.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(b.name))
  function dosesOn(k) {
    const out = []
    for (const m of medsOrdered()) {
      if (!activeOn(m, k)) continue
      for (const s of SLOTS) if (m.slots.includes(s)) out.push({ m, s, key: `${m.id}:${s}`, at: logs.get(k)?.taken?.[`${m.id}:${s}`] || 0 })
    }
    return out
  }
  const isComplete = (k) => { const d = dosesOn(k); return d.length > 0 && d.every((x) => x.at) }
  const hasSamples = () => [...meds.values()].some((m) => m.sample)
  const nowSlot = () => (new Date().getHours() < 15 ? 'am' : 'pm')

  function streakInfo() {
    let n = 0
    let d = todayD()
    if (!isComplete(todayKey)) d = addDays(d, -1)
    for (let i = 0; i < 500; i++) { if (isComplete(keyOf(d))) { n++; d = addDays(d, -1) } else break }
    return n
  }
  function adherence() {
    // last 30 days; today counts its taken doses, plus the morning ones once it is afternoon
    let due = 0, took = 0
    const h = new Date().getHours()
    for (let i = 0; i < 30; i++) {
      const k = keyOf(addDays(todayD(), -i))
      for (const x of dosesOn(k)) {
        if (i === 0 && !x.at && !(x.s === 'am' && h >= 15)) continue
        due++; if (x.at) took++
      }
    }
    return due ? Math.round((took / due) * 100) : null
  }

  // ───────────────────────── persistence ─────────────────────────
  let saveWarned = 0
  const warn = () => { if (Date.now() - saveWarned > 8000) { saveWarned = Date.now(); toast('Couldn’t save — check your connection', null) } }
  async function saveLog(k) {
    const r = logs.get(k)
    try {
      if (!r || !Object.keys(r.taken).length) { logs.delete(k); await ctx.store.delete('log:' + k) }
      else await ctx.store.put('log:' + k, { d: k, taken: r.taken, ...(r.sample ? { sample: true } : {}) })
    } catch { warn() }
  }
  async function saveMed(m) { try { await ctx.store.put('med:' + m.id, { ...m }) } catch { warn() } }
  async function dropMed(id) { try { await ctx.store.delete('med:' + id) } catch { warn() } }

  function seedExamples() {
    const start = keyOf(addDays(todayD(), -20))
    const list = [
      { name: 'Vitamin D3', dose: '2,000 IU', color: SWATCH[0], slots: ['am'], note: 'With food' },
      { name: 'Omega-3', dose: '1 g', color: SWATCH[4], slots: ['am', 'pm'], note: 'With food' },
      { name: 'Cetirizine', dose: '10 mg', color: SWATCH[2], slots: ['pm'], note: '' },
      { name: 'Magnesium', dose: '200 mg', color: SWATCH[3], slots: ['pm'], note: 'Before bed' }
    ].map((m, i) => ({ id: 'ex' + i + uid(), ...m, created: start, order: i, sample: true }))
    for (const m of list) meds.set(m.id, m)
    // 20 past days, nearly perfect, with two forgotten doses; today: the morning is done
    const misses = { 5: `${list[3].id}:pm`, 9: `${list[1].id}:am`, 14: `${list[2].id}:pm` }
    const h = new Date().getHours()
    for (let i = 0; i <= 20; i++) {
      const D = addDays(todayD(), -i), k = keyOf(D), taken = {}
      for (const m of list) for (const s of m.slots) {
        const key = `${m.id}:${s}`
        if (misses[i] === key) continue
        if (i === 0 && (s === 'pm' || h < 9)) continue
        taken[key] = D.getTime() + (SLOT_HOUR[s] + (s === 'am' ? 0.1 : 0.4)) * 36e5 + Math.round(Math.random() * 20) * 6e4
      }
      if (Object.keys(taken).length) logs.set(k, { d: k, taken, sample: true })
    }
  }
  async function persistSeed() {
    try {
      await ctx.store.put('meta', { seeded: true })
      await Promise.all([...meds.values()].filter((m) => m.sample).map(saveMed))
      await Promise.all([...logs.values()].filter((l) => l.sample).map((l) => saveLog(l.d)))
    } catch {}
  }

  async function load() {
    const rows = await ctx.store.list()
    meds.clear(); logs.clear()
    let meta = null
    for (const { key, value } of rows || []) {
      if (!value) continue
      if (key === 'meta') meta = value
      else if (key.startsWith('med:') && typeof value.name === 'string') {
        const slots = Array.isArray(value.slots) ? value.slots.filter((s) => s === 'am' || s === 'pm') : []
        meds.set(key.slice(4), {
          id: key.slice(4), name: value.name.slice(0, 40), dose: String(value.dose || '').slice(0, 24),
          color: hexRgb(value.color) ? value.color : SWATCH[0], slots: slots.length ? slots : ['am'],
          note: String(value.note || '').slice(0, 30), created: /^\d{4}-\d\d-\d\d$/.test(value.created) ? value.created : '2000-01-01',
          ...(value.ended ? { ended: String(value.ended) } : {}), order: Number(value.order) || 0, ...(value.sample ? { sample: true } : {})
        })
      } else if (key.startsWith('log:') && value.taken && typeof value.taken === 'object') {
        const k = key.slice(4)
        if (!/^\d{4}-\d\d-\d\d$/.test(k)) continue
        logs.set(k, { d: k, taken: { ...value.taken }, ...(value.sample ? { sample: true } : {}) })
      }
    }
    if (!meta?.seeded && !meds.size) { seedExamples(); persistSeed() }
  }

  // ───────────────────────── one rAF loop (tweens + confetti) ─────────────────────────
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

  let shownNum = 0, numTask = null
  function tweenNum(to) {
    const els = () => app.querySelectorAll('[data-num]')
    const set = (v) => els().forEach((e) => { e.textContent = nf0.format(Math.round(v)) })
    if (numTask) { fxTasks.delete(numTask); numTask = null }
    if (reduced || shownNum === to) { shownNum = to; set(to); return }
    const from = shownNum, t0 = performance.now()
    numTask = {
      step(now) { const p = clamp((now - t0) / 520, 0, 1); shownNum = from + (to - from) * (1 - Math.pow(1 - p, 3)); set(shownNum); return p < 1 },
      end() { shownNum = to; set(to); numTask = null }
    }
    fxTasks.add(numTask); kick()
  }

  // falling capsules when a day is complete; a bigger shower on streak milestones
  function celebrate(big) {
    if (reduced) return
    const ab = app.getBoundingClientRect()
    const W = ab.width, H = ab.height, dpr = Math.min(2, window.devicePixelRatio || 1)
    fx.width = Math.round(W * dpr); fx.height = Math.round(H * dpr)
    const c = fx.getContext('2d')
    const cols = [...SWATCH.slice(0, 6), P.ac, P.am, P.pm]
    const ps = []
    const n = big ? 90 : 46
    for (let i = 0; i < n; i++) {
      ps.push({ x: W * (0.1 + Math.random() * 0.8), y: -20 - Math.random() * H * 0.5, vx: (Math.random() - 0.5) * 80, vy: 120 + Math.random() * 160,
        a: Math.random() * Math.PI, va: (Math.random() - 0.5) * 7, s: 0.8 + Math.random() * 0.7, c: cols[i % cols.length], life: 1, burst: i < n / 3 })
    }
    // a third of them burst up from the summary instead of raining
    const sumEl = app.querySelector('.sum')
    if (sumEl) {
      const sb = sumEl.getBoundingClientRect()
      for (const p of ps) if (p.burst) { const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.2, sp = 260 + Math.random() * 320; p.x = sb.left - ab.left + 50; p.y = sb.top - ab.top + 30; p.vx = Math.cos(ang) * sp; p.vy = Math.sin(ang) * sp }
    }
    let last = performance.now()
    fxTasks.add({
      step(now) {
        const dt = Math.min(0.04, (now - last) / 1000); last = now
        c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vy += 420 * dt; p.vx *= 0.99; p.x += p.vx * dt; p.y += p.vy * dt; p.a += p.va * dt
          if (p.y > H + 30) { p.life = 0; continue }
          if (p.y > H * 0.7) p.life -= dt * 1.6
          if (p.life <= 0) continue
          alive++
          c.save(); c.globalAlpha = clamp(p.life * 1.5, 0, 1); c.translate(p.x, p.y); c.rotate(p.a); c.scale(p.s, p.s)
          const r = 5, L = 9
          c.fillStyle = p.c
          c.beginPath(); c.moveTo(0, -r); c.lineTo(-L + r, -r); c.arc(-L + r, 0, r, -Math.PI / 2, Math.PI / 2, true); c.lineTo(0, r); c.closePath(); c.fill()
          c.fillStyle = dark ? mix(p.c, '#ffffff', 0.55) : mix(p.c, '#ffffff', 0.7)
          c.beginPath(); c.moveTo(0, -r); c.lineTo(L - r, -r); c.arc(L - r, 0, r, -Math.PI / 2, Math.PI / 2); c.lineTo(0, r); c.closePath(); c.fill()
          c.restore()
        }
        return alive > 0
      },
      end() { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, fx.width, fx.height) }
    })
    kick()
  }

  // ───────────────────────── toast ─────────────────────────
  let toastTimer = 0, undoFn = null
  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.classList.toggle('nobtn', !undo)
    toastEl.classList.add('on')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 4200 : 2600)
  }
  cleanups.push(() => clearTimeout(toastTimer))
  toastEl.querySelector('button').addEventListener('click', () => {
    const f = undoFn; undoFn = null; toastEl.classList.remove('on'); clearTimeout(toastTimer)
    if (f) f()
  })

  // ───────────────────────── render ─────────────────────────
  function weekDays() {
    const t = todayD()
    const start = addDays(t, -t.getDay()) // en-US week: Sunday first
    return Array.from({ length: 7 }, (_, i) => { const d = addDays(start, i); return { d, k: keyOf(d) } })
  }
  function cellFor(k, s) {
    const ds = dosesOn(k).filter((x) => x.s === s)
    if (k > todayKey) return { cls: 'fut', f: 0, html: '' }
    if (!ds.length) return { cls: 'none', f: 0, html: '' }
    const n = ds.filter((x) => x.at).length
    if (n === ds.length) return { cls: 'full', f: 100, html: ic(I.check), n, of: ds.length }
    const past = k < todayKey || (s === 'am' && new Date().getHours() >= 15)
    if (n === 0) return past ? { cls: 'miss', f: 0, html: '<span></span>', n, of: ds.length } : { cls: 'open', f: 0, html: `<span>${ds.length}</span>`, n, of: ds.length }
    return { cls: 'part', f: Math.round((n / ds.length) * 100), html: `<span>${n}/${ds.length}</span>`, n, of: ds.length }
  }

  function organizer() {
    const wk = weekDays()
    let h = '<div class="org" role="grid" aria-label="This week"><span></span>'
    for (const { d, k } of wk) {
      h += `<button class="dh${k === todayKey ? ' today' : ''}${k === sel ? ' sel' : ''}${k > todayKey ? ' fut' : ''}" data-act="day" data-k="${k}" ${k > todayKey ? 'disabled' : ''} aria-label="${esc(fmtMed.format(d))}">${fmtNarrow.format(d)}<b>${d.getDate()}</b></button>`
    }
    for (const s of SLOTS) {
      h += `<span class="rl ${s}" aria-label="${SLOT_NAME[s]}">${ic(s === 'am' ? I.sun : I.moon)}</span>`
      for (const { d, k } of wk) {
        const c = cellFor(k, s)
        const label = c.of ? `${fmtMed.format(d)} ${SLOT_NAME[s]}: ${c.n} of ${c.of} taken` : `${fmtMed.format(d)} ${SLOT_NAME[s]}`
        h += `<button class="cell ${s} ${c.cls}${k === sel && k !== todayKey ? ' sel' : ''}" data-act="day" data-k="${k}" ${k > todayKey ? 'disabled' : ''} aria-label="${esc(label)}" style="--f:${c.f}%"><i class="fill"></i>${c.html}</button>`
      }
    }
    return h + '</div>'
  }

  function doseRow(x, k) {
    const m = x.m
    const meta = [m.dose, m.note].filter(Boolean).map(esc).join(' · ')
    const when = x.at ? `<span class="when">${k === todayKey ? `Taken ${fmtTime.format(new Date(x.at))}` : 'Taken'}</span>${meta ? ' · ' : ''}` : ''
    return `<li class="dose${x.at ? ' on' : ''}" data-key="${esc(x.key)}">
<button class="body" data-act="edit" data-id="${esc(m.id)}" aria-label="Edit ${esc(m.name)}">${capsule(m.color)}<span class="tx"><b>${esc(m.name)}${m.sample ? '<span class="tag">EXAMPLE</span>' : ''}</b><small>${when}${meta || (x.at ? '' : 'Tap to edit')}</small></span></button>
<button class="chk" data-act="toggle" data-key="${esc(x.key)}" aria-pressed="${x.at ? 'true' : 'false'}" aria-label="${x.at ? 'Mark not taken' : 'Mark taken'}: ${esc(m.name)}, ${SLOT_NAME[x.s].toLowerCase()}">${ic(I.check)}</button></li>`
  }

  function renderCompact() {
    const ds = dosesOn(todayKey), took = ds.filter((x) => x.at).length, streak = streakInfo()
    const wk = weekDays()
    const tile = (s) => {
      const l = ds.filter((x) => x.s === s), n = l.filter((x) => x.at).length
      const caps = l.slice(0, 5).map((x) => capsule(x.m.color, x.at ? 'done' : '')).join('')
      return `<div class="card tile ${s}"><div class="th">${ic(s === 'am' ? I.sun : I.moon)}${SLOT_NAME[s]}<span>${n}/${l.length}</span></div><div class="tb"><i style="width:${l.length ? (n / l.length) * 100 : 0}%"></i></div><div class="tcaps">${caps}</div>${l.length ? `<button class="${n === l.length ? 'done' : ''}" data-act="all" data-slot="${s}">${n === l.length ? 'All taken' : 'Take all'}</button>` : ''}</div>`
    }
    scroller.innerHTML = `<div class="cmp">
<div class="ch"><div class="t"><div class="eyebrow">Pills · today</div><div class="big"><span data-num>${nf0.format(shownNum)}</span> <small>of ${ds.length} taken</small></div></div><span class="streak${streak ? '' : ' off'}">${ic(I.flame)}${nf0.format(streak)}</span></div>
<div class="tiles">${tile('am')}${tile('pm')}</div>
<div class="wk">${wk.map(({ d, k }) => { const a = cellFor(k, 'am'), b = cellFor(k, 'pm'); const cl = (c, s) => `${s}${c.cls === 'full' ? ' f' : c.cls === 'part' ? ' f p' : c.cls === 'miss' ? ' m' : ''}`; return `<div class="${k === todayKey ? 'today' : ''}">${fmtNarrow.format(d)}<i class="${cl(a, 'am')}"></i><i class="${cl(b, 'pm')}"></i></div>` }).join('')}</div>
</div>`
    tweenNum(took)
  }

  function renderAll() {
    if (!loaded) return
    if (compact) return renderCompact()
    if (sel && (sel > todayKey || sel < weekDays()[0].k || sel === todayKey)) sel = null
    const vk = sel || todayKey
    const t = todayD()
    const ds = dosesOn(vk)
    const todayDoses = dosesOn(todayKey)
    const took = todayDoses.filter((x) => x.at).length
    const streak = streakInfo()
    const adh = adherence()
    const active = medsOrdered().filter((m) => activeOn(m, todayKey))
    const st = scroller.scrollTop
    const ns = nowSlot()
    const leftNow = todayDoses.filter((x) => !x.at && x.s === ns).length
    const statusLine = !todayDoses.length ? 'Nothing scheduled today'
      : took === todayDoses.length ? '<span class="ok">All done for today</span>'
      : leftNow ? `${SLOT_NAME[ns]} · ${plural(leftNow, 'dose', 'doses')} to take`
      : ns === 'pm' && todayDoses.some((x) => !x.at && x.s === 'am') ? 'A morning dose was skipped'
      : `Evening · ${plural(todayDoses.filter((x) => !x.at).length, 'dose', 'doses')} later`

    let body = ''
    if (!meds.size || !active.length && !ds.length) {
      body = `<div class="card empty">
<div class="caps">${capsule(SWATCH[0]).replace('class="cap ', 'style="left:6px;top:20px;transform:rotate(-14deg)" class="cap ')}${capsule(SWATCH[3]).replace('class="cap ', 'style="left:44px;top:0" class="cap ')}${capsule(SWATCH[5]).replace('class="cap ', 'style="left:84px;top:26px;transform:rotate(18deg)" class="cap ')}</div>
<b>Your pill box is empty</b><p>Add what you take each morning and evening, then check each dose off with one tap. Streaks build themselves.</p>
<button class="pbtn" data-act="add">${ic(I.plus)}Add a medication</button>
<button class="sbtn" data-act="example">Try an example</button></div>`
    } else {
      if (sel) body += `<div class="dbar"><span>Editing ${esc(fmtLong.format(parseKey(sel)))}</span><button data-act="back">${ic(I.back)}Today</button></div>`
      for (const s of SLOTS) {
        const l = ds.filter((x) => x.s === s)
        const n = l.filter((x) => x.at).length
        const isNow = !sel && s === ns && n < l.length
        const right = !l.length ? '<span class="cnt">None</span>'
          : n === l.length ? `<span class="cnt ok">${l.length === 1 ? 'Taken' : 'All taken'}</span>`
          : l.length - n > 1 ? `<button class="all" data-act="all" data-slot="${s}">Take all ${l.length - n}</button>` : `<span class="cnt">${n} of ${l.length}</span>`
        body += `<div class="sec ${s}"><h2>${ic(s === 'am' ? I.sun : I.moon)}${SLOT_NAME[s]}${isNow ? '<em>Now</em>' : ''}</h2>${right}</div>
<div class="card"><ul class="list${stagger ? ' stag' : ''}">${l.length ? l.map((x) => doseRow(x, vk)).join('') : `<li class="slotempty">Nothing scheduled in the ${SLOT_NAME[s].toLowerCase()}</li>`}</ul></div>`
      }
      body += `<div class="sec"><h2>Overview</h2><span class="cnt">Last 30 days</span></div>
<div class="stats"><div class="card st"><b>${nf0.format(streak)}<small>${streak === 1 ? ' day' : ' days'}</small></b><span>Day streak</span></div><div class="card st"><b>${adh == null ? '–' : nf0.format(adh)}<small>${adh == null ? '' : '%'}</small></b><span>Doses taken</span></div><div class="card st"><b>${nf0.format(active.length)}</b><span>${active.length === 1 ? 'Medication' : 'Medications'}</span></div></div>
<div class="sec"><h2>Your list</h2><span class="cnt">Tap to edit</span></div>
<div class="meds">${active.map((m) => `<button class="mchip" data-act="edit" data-id="${esc(m.id)}">${capsule(m.color)}${esc(m.name)}</button>`).join('')}<button class="mchip add" data-act="add">${ic(I.plus)}Add</button></div>
<p class="foot">Pills keeps a private record of what you mark as taken. It doesn’t replace your prescriber’s or pharmacist’s instructions.</p>`
    }

    scroller.innerHTML = `
<div class="hd">
  <div class="t"><div class="eyebrow">${esc(fmtLong.format(t))}</div><h1>Pills</h1></div>
  <span class="streak${streak ? '' : ' off'}" aria-label="${streak}-day streak">${ic(I.flame)}${nf0.format(streak)}</span>
  <button class="ib" data-act="add" aria-label="Add a medication">${ic(I.plus)}</button>
</div>
${hasSamples() ? `<div class="banner"><span>These are example medications. Clear them to build your own list.</span><button data-act="clear-ex">Clear</button></div>` : ''}
${meds.size ? `<div class="card hero">
  <div class="sum"><div class="big"><span data-num>${nf0.format(shownNum)}</span><small>/${todayDoses.length}</small></div><div class="lbl2"><b>Doses taken today</b><span>${statusLine}</span></div></div>
  <div class="bar"><i style="width:${todayDoses.length ? (took / todayDoses.length) * 100 : 0}%"></i></div>
  ${organizer()}
  <div class="orgx"><span><i style="background:var(--am)"></i>Morning</span><span><i style="background:var(--pm)"></i>Evening</span><span><i style="background:var(--miss);border-radius:50%;width:8px;height:8px"></i>Missed</span></div>
</div>` : ''}
${body}`
    scroller.scrollTop = st
    stagger = false
    tweenNum(took)
  }

  // ───────────────────────── actions ─────────────────────────
  let celebTimer = 0
  cleanups.push(() => clearTimeout(celebTimer))
  function setTaken(k, keys, on) {
    const wasDone = isComplete(k)
    const r = logs.get(k) || { d: k, taken: {} }
    logs.set(k, r)
    const prev = {}
    for (const key of keys) {
      prev[key] = r.taken[key] || 0
      if (on) {
        const slot = key.split(':').pop()
        r.taken[key] = k === todayKey ? Date.now() : parseKey(k).getTime() + SLOT_HOUR[slot] * 36e5
      } else delete r.taken[key]
    }
    saveLog(k)
    renderAll()
    if (on) for (const key of keys) app.querySelector(`.dose[data-key="${CSS.escape(key)}"]`)?.classList.add('pop')
    const nowDone = isComplete(k)
    if (nowDone && !wasDone && k === todayKey) {
      const s = streakInfo()
      const milestone = [3, 7, 14, 21, 30, 50, 60, 90, 100, 180, 365].includes(s)
      clearTimeout(celebTimer); celebTimer = setTimeout(() => celebrate(milestone), 220)
      toast(milestone ? `${s}-day streak — every dose, every day` : s > 1 ? `All done · ${s}-day streak` : 'All done for today', null)
    }
    return () => {
      const d = logs.get(k) || { d: k, taken: {} }; logs.set(k, d)
      for (const key of keys) { if (prev[key]) d.taken[key] = prev[key]; else delete d.taken[key] }
      saveLog(k); renderAll()
    }
  }
  function toggle(key) {
    const k = sel || todayKey
    const on = !logs.get(k)?.taken?.[key]
    const undo = setTaken(k, [key], on)
    if (!on) { const m = meds.get(key.split(':')[0]); toast(`${m?.name || 'Dose'} unmarked`, undo) }
  }
  function takeAll(slot) {
    const k = compact ? todayKey : sel || todayKey
    const keys = dosesOn(k).filter((x) => x.s === slot && !x.at).map((x) => x.key)
    if (!keys.length) return
    const wasDone = isComplete(k)
    const undo = setTaken(k, keys, true)
    if (!(isComplete(k) && !wasDone && k === todayKey)) toast(`${SLOT_NAME[slot]} · ${plural(keys.length, 'dose', 'doses')} taken`, undo)
  }
  async function clearExamples() {
    const exIds = new Set([...meds.values()].filter((m) => m.sample).map((m) => m.id))
    const snapMeds = [...meds.values()].filter((m) => m.sample)
    const snapLogs = new Map([...logs].map(([k, r]) => [k, { ...r, taken: { ...r.taken } }]))
    exIds.forEach((id) => meds.delete(id))
    const touched = []
    for (const [k, r] of logs) {
      const keys = Object.keys(r.taken)
      if (!r.sample && !keys.some((x) => exIds.has(x.split(':')[0]))) continue
      for (const x of keys) if (exIds.has(x.split(':')[0])) delete r.taken[x]
      delete r.sample
      touched.push(k)
    }
    sel = null; ctx.setState?.({ sel: null }); stagger = true; shownNum = 0
    renderAll()
    await Promise.all([...exIds].map(dropMed).concat(touched.map(saveLog)))
    toast('Examples cleared', async () => {
      for (const m of snapMeds) meds.set(m.id, m)
      for (const k of touched) { const r = snapLogs.get(k); if (r) logs.set(k, r) }
      stagger = true; renderAll()
      await Promise.all(snapMeds.map(saveMed).concat(touched.map(saveLog)))
    })
  }

  scroller.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]')
    if (!b || b.disabled) return
    const act = b.dataset.act
    if (act === 'retry') { boot(); return }
    if (!loaded) return
    if (act === 'toggle') toggle(b.dataset.key)
    else if (act === 'all') takeAll(b.dataset.slot)
    else if (act === 'day') { const k = b.dataset.k; sel = k === todayKey || k === sel ? null : k; ctx.setState?.({ sel }); stagger = true; renderAll() }
    else if (act === 'back') { sel = null; ctx.setState?.({ sel: null }); stagger = true; renderAll() }
    else if (act === 'add') openSheet(null)
    else if (act === 'edit') openSheet(b.dataset.id)
    else if (act === 'clear-ex') clearExamples()
    else if (act === 'example') { seedExamples(); stagger = true; renderAll(); persistSeed(); toast('Example list added — clear it any time', null) }
  })

  // ───────────────────────── add / edit sheet ─────────────────────────
  let draft = null
  function sheetHtml() {
    const editing = !!draft.id && meds.has(draft.id)
    return `
<div class="shd"><span class="pv">${capsule(draft.color)}</span><b>${editing ? 'Edit medication' : 'New medication'}</b><button class="ib soft" data-sact="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="lbl">Name</div>
<input class="in" data-f="name" maxlength="40" placeholder="e.g. Vitamin D" autocomplete="off" autocapitalize="words" enterkeyhint="next" value="${esc(draft.name)}">
<div class="lbl">Dose</div>
<input class="in" data-f="dose" maxlength="24" placeholder="e.g. 10 mg or 1 tablet" autocomplete="off" enterkeyhint="done" value="${esc(draft.dose)}">
<div class="lbl">When</div>
<div class="segc" data-g="slots">${[['am', 'Morning', I.sun], ['pm', 'Evening', I.moon], ['both', 'Both', '']].map(([v, l, i]) => `<button data-sact="slots" data-v="${v}" class="${(v === 'both' ? draft.slots.length === 2 : draft.slots.length === 1 && draft.slots[0] === v) ? 'on' : ''}">${i ? ic(i) : ''}${l}</button>`).join('')}</div>
<div class="lbl">Color</div>
<div class="sw">${SWATCH.map((c) => `<button data-sact="color" data-v="${c}" class="${c === draft.color ? 'on' : ''}" aria-label="${SWATCH_NAME[SWATCH.indexOf(c)]}" aria-pressed="${c === draft.color}"><i style="background:${c}"></i></button>`).join('')}</div>
<div class="lbl">Note</div>
<div class="chips">${NOTES.map((n) => `<button data-sact="note" data-v="${esc(n)}" class="${draft.note === n ? 'on' : ''}">${esc(n)}</button>`).join('')}</div>
<div class="sact">${editing ? `<button class="del" data-sact="remove">${ic(I.trash)}Remove</button>` : ''}<button class="save" data-sact="save" ${draft.name.trim() ? '' : 'disabled'}>${editing ? 'Save' : 'Add to my list'}</button></div>
<div class="sinfo">${editing ? 'Removing it stops future doses. Past check-offs stay in your history.' : 'It starts today, in the times you pick.'}</div>`
  }
  function openSheet(id) {
    const m = id ? meds.get(id) : null
    const used = new Set([...meds.values()].map((x) => x.color))
    draft = m ? { ...m, slots: [...m.slots] } : { id: null, name: '', dose: '', color: SWATCH.find((c) => !used.has(c)) || SWATCH[0], slots: [nowSlot()], note: '' }
    toastEl.classList.remove('on'); clearTimeout(toastTimer); undoFn = null
    sbody.innerHTML = sheetHtml()
    layer.classList.add('show')
    void layer.offsetWidth
    layer.classList.add('open')
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    try { document.activeElement?.blur?.() } catch {}
    setTimeout(() => { if (!layer.classList.contains('open')) layer.classList.remove('show') }, reduced ? 0 : 340)
  }
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  sbody.addEventListener('input', (e) => {
    const f = e.target.dataset?.f; if (!f || !draft) return
    draft[f] = e.target.value
    const sv = sbody.querySelector('[data-sact=save]'); if (sv) sv.disabled = !draft.name.trim()
  })
  sbody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    if (e.target.dataset?.f === 'name') { e.preventDefault(); sbody.querySelector('[data-f=dose]')?.focus() }
    else if (e.target.dataset?.f === 'dose') { e.preventDefault(); e.target.blur() }
  })
  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sact]'); if (!b || !draft) return
    const a = b.dataset.sact
    const pick = () => { b.parentElement.querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x === b); if (x.hasAttribute('aria-pressed')) x.setAttribute('aria-pressed', String(x === b)) }) }
    if (a === 'close') return closeSheet()
    if (a === 'slots') { draft.slots = b.dataset.v === 'both' ? ['am', 'pm'] : [b.dataset.v]; pick() }
    else if (a === 'color') { draft.color = b.dataset.v; pick(); const pv = sbody.querySelector('.pv'); if (pv) pv.innerHTML = capsule(draft.color) }
    else if (a === 'note') { const v = b.dataset.v; draft.note = draft.note === v ? '' : v; b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b && !!draft.note)) }
    else if (a === 'save') {
      const name = draft.name.trim().slice(0, 40); if (!name) return
      const was = draft.id ? meds.get(draft.id) : null
      const m = { ...(was || {}), id: draft.id || uid(), name, dose: draft.dose.trim().slice(0, 24), color: draft.color, slots: SLOTS.filter((s) => draft.slots.includes(s)), note: draft.note,
        created: was?.created || todayKey, order: was?.order ?? (Math.max(0, ...[...meds.values()].map((x) => x.order || 0)) + 1) }
      if (was?.sample) delete m.sample // edited examples become the user's own
      const reslot = was && !was.sample && was.created < todayKey && m.slots.join() !== was.slots.join()
      if (reslot) {
        // a new schedule starts today; the old record ends today so past days keep their slots
        meds.set(was.id, { ...was, ended: todayKey }); saveMed(meds.get(was.id))
        m.id = uid(); m.created = todayKey; delete m.ended
        const r = logs.get(todayKey)
        if (r) {
          for (const s of SLOTS) {
            const at = r.taken[`${was.id}:${s}`]
            if (!at) continue
            delete r.taken[`${was.id}:${s}`]
            if (m.slots.includes(s)) r.taken[`${m.id}:${s}`] = at
          }
          saveLog(todayKey)
        }
      }
      meds.set(m.id, m)
      saveMed(m)
      closeSheet(); stagger = !was; renderAll()
      toast(was ? `${name} saved` : `${name} added to your ${m.slots.length === 2 ? 'mornings and evenings' : SLOT_NAME[m.slots[0]].toLowerCase() + 's'}`, null)
    } else if (a === 'remove') {
      const m = meds.get(draft.id); if (!m) return
      const before = { ...m }
      if (m.sample || m.created >= todayKey) { meds.delete(m.id); dropMed(m.id) }
      else { m.ended = todayKey; saveMed(m) }
      closeSheet(); renderAll()
      toast(`${m.name} removed`, () => { meds.set(before.id, before); saveMed(before); renderAll() })
    }
  })
  // swipe down to dismiss (grab bar and sheet header)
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
    panel.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') start(e) })
    const pm = (e) => { if (e.pointerType === 'mouse') move(e) }
    const pu = (e) => { if (e.pointerType === 'mouse') end() }
    window.addEventListener('pointermove', pm); window.addEventListener('pointerup', pu)
    cleanups.push(() => { window.removeEventListener('pointermove', pm); window.removeEventListener('pointerup', pu) })
  }

  // ───────────────────────── clock: midnight rollover + slot change ─────────────────────────
  let tick = 0, lastSlot = nowSlot()
  const startTick = () => {
    clearInterval(tick)
    tick = setInterval(() => {
      if (ctx.paused || !loaded) return
      const k = keyOf(todayD())
      if (k !== todayKey) { todayKey = k; sel = null; stagger = true; renderAll(); return }
      if (nowSlot() !== lastSlot) { lastSlot = nowSlot(); if (!layer.classList.contains('open')) renderAll() }
    }, 60000)
  }
  cleanups.push(() => clearInterval(tick))
  cleanups.push(ctx.onPause?.(() => { clearInterval(tick); tick = 0; cancelAnimationFrame(raf); raf = 0 }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => {
    startTick()
    const k = keyOf(todayD())
    if (loaded && k !== todayKey) { todayKey = k; sel = null }
    if (loaded && !layer.classList.contains('open')) renderAll()
    kick()
  }) || (() => {}))
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); if (loaded) renderAll() }) || (() => {}))

  try { const ro = new ResizeObserver(() => sizeCheck()); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // ───────────────────────── boot ─────────────────────────
  async function boot() {
    loaded = false
    try {
      await load()
      loaded = true
      todayKey = keyOf(todayD())
      compact = app.clientHeight > 0 && app.clientHeight < 560
      app.classList.toggle('compact', compact)
      stagger = true
      renderAll()
      startTick()
    } catch (e) {
      scroller.innerHTML = `<div class="card err">${ic(I.cross)}<b>Couldn’t open your pill box</b><p>${esc(e?.message || 'Something went wrong.')}</p><button class="pbtn" data-act="retry">Try again</button></div>`
    }
  }
  sizeCheck()
  await boot()
}
