// nexow:mobile-ready
// Day Planner — hourly time blocks for the day on a vertical timeline, with a live now-line.
// Tap empty time to add a block, hold a block to move it, drag its bottom grip to resize,
// tap it to edit. A "dusk" look: orchid → coral accent, six block colors.
//
// STORAGE (ctx.store, one key per block so two devices never clobber each other)
//   block:<id> -> { id, day:'YYYY-MM-DD' (local), s (start, minutes after midnight),
//                   d (duration, minutes, multiple of 5), t (title), c (color key),
//                   done (bool), at (created ms), sample? (true for removable examples) }
//   meta       -> { seeded: true }   the example day is only ever added once
// ctx.state keeps UI prefs only: { hintDone }.
// Dates are LOCAL days built with getFullYear/getMonth/getDate (DST safe). Nothing is ever
// pruned automatically: the user deletes blocks, so the key count follows what they wrote.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('dp')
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
  const CATS = [
    { k: 'work', name: 'Work', light: '#5b5bd6', dark: '#9396fa' },
    { k: 'meet', name: 'Meeting', light: '#0284c7', dark: '#4cc3f7' },
    { k: 'health', name: 'Health', light: '#15a34a', dark: '#4ade80' },
    { k: 'life', name: 'Personal', light: '#e0336e', dark: '#fb7fa5' },
    { k: 'learn', name: 'Learning', light: '#d97706', dark: '#fbbf24' },
    { k: 'rest', name: 'Rest', light: '#64748b', dark: '#a3b1c6' }
  ]
  const CAT = Object.fromEntries(CATS.map((c) => [c.k, c]))
  let dark = false
  const cc = (k) => { const c = CAT[k] || CAT.work; return dark ? c.dark : c.light }
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#ee7ee0' : '#b8279f'
    const bg = dark ? mix(bg0, '#3a1636', 0.2) : mix(bg0, '#fbe6f3', 0.6)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.06),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.48),
      '--hair': dark ? mix(bg, tx, 0.12) : mix('#ffffff', '#4a1240', 0.1),
      '--grid': dark ? mix(bg, tx, 0.09) : mix(bg, '#4a1240', 0.09),
      '--ac': ac,
      '--ac2': dark ? '#ffa184' : '#f2643f',
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.1),
      '--ac-ink': '#ffffff',
      '--g1': dark ? '#a8329a' : '#b8279f',
      '--g2': dark ? '#d8644c' : '#f2643f',
      '--g0': dark ? '#5a1a55' : '#6d1660',
      '--ok': dark ? '#4ade80' : '#16a34a',
      '--del': dark ? '#f87171' : '#dc2626',
      '--past': dark ? 'rgba(0,0,0,.18)' : 'rgba(74,18,64,.035)',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(74,18,64,.05), 0 8px 24px rgba(74,18,64,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.55)' : 'rgba(40,10,36,.3)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1) }
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayKey = () => keyOf(new Date())
  const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes() + n.getSeconds() / 60 }
  const fmtWeekday = new Intl.DateTimeFormat(LOC, { weekday: 'long' })
  const fmtShortWd = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtNarrow = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const fmtMonthDay = new Intl.DateTimeFormat(LOC, { month: 'long', day: 'numeric' })
  const fmtMonthShort = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtTimeI = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtHourI = new Intl.DateTimeFormat(LOC, { hour: 'numeric' })
  const atMin = (m) => new Date(2000, 0, 1, Math.floor(m / 60), Math.round(m % 60))
  const fmtT = (m) => (m >= 1440 ? '12:00 AM' : fmtTimeI.format(atMin(m)))
  const fmtH = (m) => (m >= 1440 ? '12 AM' : fmtHourI.format(atMin(m)))
  const SUFFIX = /[\s ]?[AP]M$/
  const fmtRange = (s, e) => {
    const a = fmtT(s), b = fmtT(e)
    const sa = a.match(SUFFIX)?.[0]?.trim(), sb = b.match(SUFFIX)?.[0]?.trim()
    return `${sa && sa === sb ? a.replace(SUFFIX, '') : a} – ${b}`
  }
  const fmtDur = (m) => { m = Math.round(m); const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h}h ${r}m` : `${h}h`) : `${r}m` }
  const fmtIn = (m) => (m < 1 ? 'now' : `in ${fmtDur(m)}`)
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    left: '<path d="M15 5l-7 7 7 7"/>',
    right: '<path d="M9 5l7 7-7 7"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="3"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    spark: '<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>'
  }
  const H = 64 // px per hour on the timeline
  const PX = H / 60 // px per minute
  const GUT = 54 // hour-label gutter

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'dp-app'
  app.innerHTML = `
<style>
#root.dp{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.dp>#dp-app{overflow:hidden!important;min-height:0}
#dp-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#dp-app *{box-sizing:border-box}
#dp-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent}
#dp-app svg{max-height:none!important}
#dp-app .ic{width:20px;height:20px;flex:none}
#dp-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(96px,calc(env(safe-area-inset-bottom) + 84px))}
#dp-app .press:active{transform:scale(.95)}
/* header */
#dp-app .hd{display:flex;align-items:flex-end;gap:8px;padding:4px 2px 0}
#dp-app .hd .t{flex:1;min-width:0}
#dp-app .eyebrow{font-size:13px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;white-space:nowrap;background:linear-gradient(90deg,var(--ac),var(--ac2));-webkit-background-clip:text;background-clip:text;color:transparent;display:inline-block}
#dp-app h1{margin:2px 0 0;font-size:32px;line-height:1.08;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .nav{display:flex;align-items:center;gap:6px;flex:none;padding-bottom:2px}
#dp-app .ib{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx)}
#dp-app .ib .ic{width:18px;height:18px}
#dp-app .pill{height:34px;padding:0 13px;border-radius:17px;background:var(--sf);color:var(--ac);font-size:13.5px;font-weight:750;border:var(--border);box-shadow:var(--shadow)}
/* week */
#dp-app .week{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;margin:14px 0 0}
#dp-app .wd{height:62px;border-radius:18px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:0;position:relative;transition:background .25s,color .25s}
#dp-app .wd span{font-size:11px;font-weight:700;color:var(--mu);letter-spacing:.03em}
#dp-app .wd b{font-size:17px;font-weight:750;line-height:1.1}
#dp-app .wd i{display:block;height:4px;width:18px;border-radius:2px;background:var(--hair);overflow:hidden;margin-top:3px}
#dp-app .wd i u{display:block;height:100%;background:var(--ac);border-radius:2px}
#dp-app .wd.today b{color:var(--ac)}
#dp-app .wd.sel{background:linear-gradient(160deg,var(--g1),var(--g2));color:#fff;box-shadow:0 8px 20px color-mix(in srgb,var(--g1) 32%,transparent)}
#dp-app .wd.sel span,#dp-app .wd.sel b{color:#fff}
#dp-app .wd.sel i{background:rgba(255,255,255,.3)}
#dp-app .wd.sel i u{background:#fff}
/* now card */
#dp-app .now-card{position:relative;margin-top:14px;padding:16px 16px 14px;border-radius:24px;color:#fff;overflow:hidden;
  background:radial-gradient(120% 140% at 100% 0%,color-mix(in srgb,var(--g2) 85%,transparent) 0%,transparent 60%),linear-gradient(150deg,var(--g1) 0%,var(--g0) 100%);box-shadow:0 14px 34px color-mix(in srgb,var(--g1) 28%,transparent)}
#dp-app .now-card.calm{background:var(--sf);color:var(--tx);box-shadow:var(--shadow);border:var(--border)}
#dp-app .nc-top{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:750;letter-spacing:.07em;text-transform:uppercase;opacity:.92}
#dp-app .nc-top .live{width:8px;height:8px;border-radius:50%;background:#fff;box-shadow:0 0 0 0 rgba(255,255,255,.7);animation:dp-pulse 2s infinite}
#dp-app .nc-top .grow{flex:1}
#dp-app .nc-top .clk{font-size:13px;letter-spacing:0;text-transform:none;font-weight:700}
#dp-app .nc-t{margin-top:6px;font-size:23px;font-weight:800;letter-spacing:-.015em;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .nc-s{margin-top:3px;font-size:14px;font-weight:600;opacity:.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .now-card.calm .nc-s{color:var(--mu);opacity:1}
#dp-app .bar{margin-top:10px;height:6px;border-radius:3px;background:rgba(255,255,255,.25);overflow:hidden}
#dp-app .bar u{display:block;height:100%;border-radius:3px;background:#fff;transition:width .6s cubic-bezier(.2,.8,.2,1)}
#dp-app .nc-next{display:flex;align-items:center;gap:10px;margin-top:12px;padding:9px 12px;border-radius:16px;background:rgba(255,255,255,.14);font-size:14px;font-weight:600}
#dp-app .now-card.calm .nc-next{background:var(--sf2)}
#dp-app .nc-next .dot{width:9px;height:9px;border-radius:50%;flex:none;background:var(--c);box-shadow:0 0 0 2px rgba(255,255,255,.7)}
#dp-app .nc-next .nt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .nc-next .nt small{opacity:.8;font-weight:600;font-size:12.5px;margin-right:6px;text-transform:uppercase;letter-spacing:.05em}
#dp-app .nc-next em{font-style:normal;font-weight:750;white-space:nowrap}
/* ribbon */
#dp-app .rib{position:relative;margin-top:14px;height:30px;cursor:pointer}
#dp-app .rib .trk{position:absolute;left:0;right:0;top:4px;height:12px;border-radius:6px;background:rgba(255,255,255,.18);overflow:hidden}
#dp-app .now-card.calm .rib .trk{background:var(--sf2)}
#dp-app .rib .seg{position:absolute;top:0;bottom:0;background:#fff;opacity:.9;border-radius:2px}
#dp-app .now-card.calm .rib .seg{background:var(--c);opacity:.85}
#dp-app .rib .seg.dn{opacity:.45}
#dp-app .rib .nm{position:absolute;top:0;width:3px;height:20px;margin-left:-1.5px;border-radius:2px;background:#fff;box-shadow:0 0 0 2px color-mix(in srgb,var(--g0) 70%,transparent)}
#dp-app .rib .tk{position:absolute;top:19px;font-size:10.5px;font-weight:700;opacity:.75;transform:translateX(-50%);white-space:nowrap}
#dp-app .rib .tk:first-of-type{transform:none}
#dp-app .stats{display:flex;gap:6px;margin-top:10px;flex-wrap:wrap}
#dp-app .stat{height:26px;padding:0 10px;border-radius:13px;display:inline-flex;align-items:center;gap:5px;font-size:12.5px;font-weight:700;background:rgba(255,255,255,.16);white-space:nowrap}
#dp-app .now-card.calm .stat{background:var(--sf2);color:var(--mu)}
#dp-app .stat .ic{width:14px;height:14px}
/* banners + empty */
#dp-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600;animation:dp-in .45s both}
#dp-app .banner .ic{color:var(--ac);width:18px;height:18px}
#dp-app .banner .bt{flex:1;min-width:0;line-height:1.3}
#dp-app .banner .bt small{display:block;color:var(--mu);font-size:12.5px;font-weight:500;margin-top:1px}
#dp-app .empty{margin-top:14px;padding:18px 16px 16px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;animation:dp-in .5s both}
#dp-app .empty b{display:block;font-size:19px;font-weight:800;letter-spacing:-.01em}
#dp-app .empty p{margin:4px 0 14px;color:var(--mu);font-size:14px}
#dp-app .acts{display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
#dp-app .cta{height:46px;padding:0 18px;border-radius:23px;background:linear-gradient(135deg,var(--g1),var(--g2));color:#fff;font-weight:750;font-size:15px;display:inline-flex;align-items:center;gap:8px;box-shadow:0 6px 18px color-mix(in srgb,var(--ac) 30%,transparent)}
#dp-app .cta .ic{width:18px;height:18px}
#dp-app .ghost{height:46px;padding:0 16px;border-radius:23px;background:var(--sf2);color:var(--tx);font-weight:700;font-size:15px;display:inline-flex;align-items:center;gap:7px}
#dp-app .ghost .ic{width:17px;height:17px;color:var(--ac)}
/* timeline */
#dp-app .tlwrap{position:relative;margin-top:18px}
#dp-app .tl{position:relative;width:100%;max-width:none!important}
#dp-app .hr{position:absolute;left:0;width:${GUT - 8}px;text-align:right;font-size:11.5px;font-weight:700;color:var(--mu);transform:translateY(-50%);white-space:nowrap;letter-spacing:-.01em}
#dp-app .lane{position:absolute;left:${GUT}px;right:0;top:0;bottom:0;max-width:none!important;touch-action:pan-y;
  background-image:linear-gradient(var(--grid) 1px,transparent 1px),linear-gradient(90deg,transparent 0 3px,transparent 3px);background-size:100% ${H}px;border-left:1px solid var(--grid)}
#dp-app .lane::after{content:"";position:absolute;inset:0;pointer-events:none;background-image:repeating-linear-gradient(90deg,var(--grid) 0 4px,transparent 4px 9px);background-size:100% 1px;background-repeat:repeat-y;z-index:0;-webkit-mask:repeating-linear-gradient(180deg,transparent 0 ${H / 2}px,#000 ${H / 2}px ${H / 2 + 1}px,transparent ${H / 2 + 1}px ${H}px);mask:repeating-linear-gradient(180deg,transparent 0 ${H / 2}px,#000 ${H / 2}px ${H / 2 + 1}px,transparent ${H / 2 + 1}px ${H}px);opacity:.7}
#dp-app .past{position:absolute;left:0;right:0;top:0;background:var(--past);pointer-events:none}
#dp-app .blk{position:absolute;z-index:1;max-width:none!important;border-radius:14px;padding:6px 40px 6px 12px;overflow:hidden;cursor:pointer;touch-action:pan-y;
  background:color-mix(in srgb,var(--c) ${'14%'},var(--sf));border:1px solid color-mix(in srgb,var(--c) 22%,transparent);transition:top .25s cubic-bezier(.2,.8,.2,1),height .25s cubic-bezier(.2,.8,.2,1),left .25s,width .25s,box-shadow .2s,transform .2s,opacity .25s}
#dp-app .blk::before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--c)}
#dp-app .blk.enter{animation:dp-in .42s cubic-bezier(.2,.8,.2,1) both}
#dp-app .blk .bt{font-size:14.5px;font-weight:700;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--tx)}
#dp-app .blk .bm{font-size:12px;font-weight:600;color:color-mix(in srgb,var(--c) 70%,var(--tx));margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .blk.tiny{padding-top:0;padding-bottom:0;display:flex;align-items:center;gap:6px}
#dp-app .blk.tiny .bt{font-size:13px;flex:0 1 auto;min-width:0}
#dp-app .blk.tiny .bm{margin:0;flex:none;font-size:11.5px}
#dp-app .blk .bt.hx{display:flex;align-items:center;min-width:0}
#dp-app .blk .bt.hx .tt{min-width:0;overflow:hidden;text-overflow:ellipsis}
#dp-app .blk .ex{display:inline-block;flex:none;margin-left:6px;padding:0 6px;height:16px;line-height:16px;border-radius:8px;font-size:10px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;vertical-align:1px;color:var(--ac);background:var(--ac-soft)}
#dp-app .blk .bk{position:absolute;right:2px;top:50%;transform:translateY(-50%);width:40px;height:40px;display:grid;place-items:center;border-radius:20px}
#dp-app .blk .bk i{width:22px;height:22px;border-radius:50%;border:2px solid var(--c);display:grid;place-items:center;transition:background .2s,transform .2s;background:var(--sf)}
#dp-app .blk .bk i svg{width:13px;height:13px;color:#fff;opacity:0;transform:scale(.4);transition:opacity .15s,transform .25s cubic-bezier(.3,1.6,.5,1)}
#dp-app .blk .bk:active i{transform:scale(.85)}
#dp-app .blk.narrow{padding-right:38px}
#dp-app .blk.narrow.tall{padding-right:8px}
#dp-app .blk.narrow:not(.tiny) .bt{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
#dp-app .blk.narrow:not(.tiny) .bm{white-space:normal}
#dp-app .blk.narrow.tiny .bm{display:none}
#dp-app .blk.narrow.tiny{padding-right:36px}
#dp-app .blk.narrow.tall .bk{top:auto;bottom:8px;transform:none}
#dp-app .blk.tall .bk{top:22px;transform:none}
#dp-app .blk.tiny .bk i{width:18px;height:18px}
#dp-app .blk.tiny .bk i svg{width:11px;height:11px}
#dp-app .blk.done{opacity:.62}
#dp-app .blk.done .bt{text-decoration:line-through;text-decoration-thickness:1.5px;color:var(--mu)}
#dp-app .blk.done .bt.hx{text-decoration:none}
#dp-app .blk.done .bt.hx .tt{text-decoration:line-through;text-decoration-thickness:1.5px}
#dp-app .blk.done .bk i{background:var(--c)}
#dp-app .blk.done .bk i svg{opacity:1;transform:scale(1)}
#dp-app .blk.pop .bk i{animation:dp-pop .45s cubic-bezier(.3,1.6,.5,1)}
#dp-app .blk.cur{box-shadow:0 0 0 2px var(--c),0 6px 18px color-mix(in srgb,var(--c) 25%,transparent)}
#dp-app .blk.lift{z-index:6;transition:height .05s,box-shadow .2s,transform .2s;transform:scale(1.025);box-shadow:0 14px 34px rgba(0,0,0,.22),0 0 0 2px var(--c);opacity:1}
#dp-app .blk.lift.mv{transition:box-shadow .2s,transform .2s}
#dp-app .rz{position:absolute;left:0;right:0;bottom:0;height:16px;touch-action:none;cursor:ns-resize;display:flex;justify-content:center;align-items:flex-end;padding-bottom:4px}
#dp-app .rz i{width:26px;height:4px;border-radius:2px;background:color-mix(in srgb,var(--c) 45%,transparent)}
#dp-app .now{position:absolute;left:0;right:0;height:0;z-index:5;pointer-events:none}
#dp-app .now .ln{position:absolute;left:${GUT}px;right:0;top:-1px;height:2px;background:linear-gradient(90deg,var(--ac),var(--ac2));border-radius:1px}
#dp-app .now .dt{position:absolute;left:${GUT - 5}px;top:-5px;width:10px;height:10px;border-radius:50%;background:var(--ac);box-shadow:0 0 0 3px color-mix(in srgb,var(--ac) 25%,transparent)}
#dp-app .now .lb{position:absolute;left:0;width:${GUT - 10}px;top:-10px;height:20px;line-height:20px;text-align:center;border-radius:10px;background:var(--g1);color:#fff;font-size:10.5px;font-weight:800;white-space:nowrap;letter-spacing:-.02em}
#dp-app .ghostt{position:absolute;left:0;width:${GUT - 8}px;text-align:right;transform:translateY(-50%);font-size:11.5px;font-weight:800;color:var(--ac);z-index:7;white-space:nowrap;display:none;background:var(--bg);padding:2px 0}
#dp-app .tl.dragging .ghostt{display:block}
#dp-app .hint{margin:14px 4px 0;text-align:center;font-size:12.5px;color:var(--mu)}
/* floating */
#dp-app .fab{position:absolute;right:16px;bottom:max(18px,calc(env(safe-area-inset-bottom) + 8px));z-index:12;width:58px;height:58px;border-radius:29px;display:grid;place-items:center;color:#fff;background:linear-gradient(140deg,var(--g1),var(--g2));box-shadow:0 10px 26px color-mix(in srgb,var(--g1) 40%,transparent);transition:transform .15s;display:none}
#dp-app.ready .fab{display:grid}
#dp-app .fab .ic{width:26px;height:26px}
#dp-app .fab:active{transform:scale(.92)}
#dp-app .jump{position:absolute;left:50%;bottom:max(28px,calc(env(safe-area-inset-bottom) + 18px));z-index:12;height:38px;padding:0 14px 0 11px;border-radius:19px;display:flex;align-items:center;gap:6px;background:var(--sf);color:var(--ac);font-size:13.5px;font-weight:750;border:var(--border);box-shadow:0 6px 20px rgba(0,0,0,.14);transform:translate(-50%,16px);opacity:0;pointer-events:none;transition:transform .25s,opacity .2s}
#dp-app .jump.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#dp-app .jump .ic{width:16px;height:16px}
/* skeleton / error */
#dp-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:dp-sh 1.2s linear infinite;border-radius:18px}
#dp-app .err{margin-top:30px;padding:24px;text-align:center;background:var(--sf);border-radius:22px;border:var(--border);box-shadow:var(--shadow)}
#dp-app .err b{display:block;font-size:18px}
#dp-app .err p{color:var(--mu);margin:6px 0 16px}
/* sheet */
#dp-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #dp-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#dp-app .layer.show{display:block}
#dp-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#dp-app .layer.open .scrim{opacity:1}
#dp-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#dp-app .layer.open .panel{transform:translateY(0)}
#dp-app .panel.drag{transition:none}
#dp-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#dp-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#dp-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain}
#dp-app .shd{display:flex;align-items:center;gap:10px;margin-bottom:12px;touch-action:none}
#dp-app .shd b{flex:1;font-size:19px;font-weight:800}
#dp-app .shd .ib{box-shadow:none;background:var(--sf2)}
#dp-app .shd .ib.del{color:var(--del)}
#dp-app .tin{width:100%;height:52px;min-height:0;border:1.5px solid var(--hair);border-radius:16px;padding:0 14px;background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:650;outline:0;user-select:text;-webkit-user-select:text}
#dp-app .tin:focus{border-color:var(--ac);box-shadow:0 0 0 4px var(--ac-soft)}
#dp-app .sugs{display:flex;gap:6px;overflow-x:auto;margin:10px -18px 0;padding:0 18px 2px;scrollbar-width:none;max-width:none!important}
#dp-app .sugs::-webkit-scrollbar{display:none}
#dp-app .sug{flex:none;height:34px;padding:0 12px;border-radius:17px;background:var(--sf2);font-size:13.5px;font-weight:650;display:inline-flex;align-items:center;gap:6px}
#dp-app .sug[aria-pressed=true]{background:color-mix(in srgb,var(--c) 16%,var(--sf));box-shadow:inset 0 0 0 2px var(--c)}
#dp-app .sug i{width:8px;height:8px;border-radius:50%;background:var(--c)}
#dp-app .lbl{margin:16px 2px 8px;font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);display:flex;justify-content:space-between}
#dp-app .lbl em{font-style:normal;text-transform:none;letter-spacing:0;color:var(--tx);font-weight:700}
#dp-app .lbl em.warn{color:var(--del)}
#dp-app .trow{display:flex;align-items:center;gap:8px}
#dp-app .tbox{position:relative;flex:1;min-width:0;height:50px;border:1.5px solid var(--hair);border-radius:16px;background:var(--bg);display:flex;align-items:center;justify-content:center;gap:8px;font-size:18px;font-weight:750;cursor:pointer}
#dp-app .tbox .ic{width:18px;height:18px;color:var(--ac)}
#dp-app .tbox:focus-within{border-color:var(--ac);box-shadow:0 0 0 4px var(--ac-soft)}
#dp-app .tim{position:absolute;inset:0;width:100%;height:100%;min-height:0;opacity:0;border:0;margin:0;padding:0;font-size:16px!important;-webkit-appearance:none;appearance:none;cursor:pointer}
#dp-app .stp{width:50px;height:50px;border-radius:16px;background:var(--sf2);display:grid;place-items:center;font-size:15px!important;font-weight:800;color:var(--ac);flex:none}
#dp-app .durs{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
#dp-app .durs button{height:40px;border-radius:12px;background:var(--sf2);font-size:14px;font-weight:700;color:var(--mu)}
#dp-app .durs button.on{background:var(--g1);color:#fff}
#dp-app .cats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
#dp-app .cats button{height:42px;border-radius:14px;background:var(--sf2);display:flex;align-items:center;gap:8px;padding:0 10px;font-size:14px;font-weight:650;color:var(--tx)}
#dp-app .cats button i{width:14px;height:14px;border-radius:50%;background:var(--c);flex:none;transition:transform .2s}
#dp-app .cats button.on{background:color-mix(in srgb,var(--c) 16%,var(--sf));box-shadow:inset 0 0 0 2px var(--c)}
#dp-app .cats button.on i{transform:scale(1.15)}
#dp-app .sact{display:flex;gap:10px;margin-top:20px}
#dp-app .sact .dn{height:52px;padding:0 16px;border-radius:26px;background:var(--sf2);font-weight:750;display:flex;align-items:center;gap:6px;color:var(--ok)}
#dp-app .sact .dn.on{background:color-mix(in srgb,var(--ok) 14%,transparent)}
#dp-app .sact .save{flex:1;height:52px;border-radius:26px;background:linear-gradient(135deg,var(--g1),var(--g2));color:#fff;font-weight:800;font-size:16px}
#dp-app .sact .save[disabled]{opacity:.45}
/* toast + fx */
#dp-app .toast{position:absolute;left:50%;bottom:92px;z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:#1d1220;color:#fff;border:var(--border);font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap;min-height:50px}
#dp-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#dp-app .toast span{overflow:hidden;text-overflow:ellipsis}
#dp-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ffb3e9;font-weight:750}
#dp-app .toast.nb button{display:none}
#dp-app .toast.nb{padding-right:16px}
#dp-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#dp-app .mini{display:none}
#dp-app.compact .scroll{padding:10px 12px 12px}
#dp-app.compact .week,#dp-app.compact .tlwrap,#dp-app.compact .banner,#dp-app.compact .hint,#dp-app.compact .fab,#dp-app.compact .jump,#dp-app.compact .nav,#dp-app.compact .empty .acts,#dp-app.compact .stats{display:none}
#dp-app.compact .hd{padding:0}
#dp-app.compact h1{font-size:21px}
#dp-app.compact .eyebrow{display:none}
#dp-app.compact .now-card{margin-top:8px;padding:12px 14px 10px;border-radius:20px}
#dp-app.compact .nc-t{font-size:19px;margin-top:3px}
#dp-app.compact .nc-next{display:none}
#dp-app.compact .rib{margin-top:10px}
#dp-app.compact .mini{display:flex;flex-direction:column;gap:6px;margin-top:8px}
#dp-app .mrow{display:flex;align-items:center;gap:10px;height:34px;padding:0 12px;border-radius:12px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:13.5px;font-weight:650}
#dp-app .mrow i{width:4px;height:18px;border-radius:2px;background:var(--c);flex:none}
#dp-app .mrow span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .mrow em{font-style:normal;color:var(--mu);font-weight:700;font-size:12.5px;white-space:nowrap}
#dp-app.compact .empty{margin-top:8px;padding:12px}
@keyframes dp-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes dp-pop{0%{transform:scale(1)}40%{transform:scale(1.3)}100%{transform:scale(1)}}
@keyframes dp-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes dp-pulse{0%{box-shadow:0 0 0 0 rgba(255,255,255,.7)}70%{box-shadow:0 0 0 8px rgba(255,255,255,0)}100%{box-shadow:0 0 0 0 rgba(255,255,255,0)}}
@media (prefers-reduced-motion:reduce){#dp-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<button class="fab press" data-act="new" aria-label="Add a block">${ic(I.plus)}</button>
<button class="jump" data-act="jump">${ic(I.clock)}Now</button>
<div class="layer" role="dialog" aria-modal="true" aria-label="Edit block"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')
  const jumpBtn = app.querySelector('.jump')

  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 500); try { fitTitle() } catch {} }
  sizeCheck()
  try { const ro = new ResizeObserver(sizeCheck); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:80px;height:12px;border-radius:6px"></div><div class="sk" style="width:180px;height:32px;border-radius:10px;margin-top:8px"></div></div></div>
<div class="sk" style="height:62px;margin-top:14px"></div>
<div class="sk" style="height:150px;margin-top:14px;border-radius:24px"></div>
<div style="margin-top:22px;display:flex;flex-direction:column;gap:12px;padding-left:${GUT}px">${[52, 90, 40, 70].map((h) => `<div class="sk" style="height:${h}px;border-radius:14px"></div>`).join('')}</div>`

  // ───────────────────────── one rAF loop (fx + drag autoscroll) ─────────────────────────
  const tasks = new Set()
  let raf = 0
  function loop(now) {
    raf = 0
    for (const t of [...tasks]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { tasks.delete(t); try { t.end?.() } catch {} }
    }
    if (tasks.size && !ctx.paused) raf = requestAnimationFrame(loop)
  }
  const kick = () => { if (!raf && tasks.size && !ctx.paused) raf = requestAnimationFrame(loop) }
  const stopLoop = () => { cancelAnimationFrame(raf); raf = 0 }
  cleanups.push(() => { stopLoop(); for (const t of tasks) { try { t.end?.() } catch {} } tasks.clear() })

  let fxCanvas = null
  function burst(x, y, big) {
    if (reduced) return
    if (!fxCanvas) {
      fxCanvas = document.createElement('canvas')
      fxCanvas.className = 'fx'
      app.appendChild(fxCanvas)
    }
    const r = app.getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = Math.round(r.width * dpr); fxCanvas.height = Math.round(r.height * dpr)
    fxCanvas.style.width = r.width + 'px'; fxCanvas.style.height = r.height + 'px'
    const g = fxCanvas.getContext('2d')
    const cols = [getComputedStyle(app).getPropertyValue('--ac').trim(), getComputedStyle(app).getPropertyValue('--ac2').trim(), ...CATS.map((c) => cc(c.k))]
    const n = big ? 90 : 22
    const ps = Array.from({ length: n }, () => {
      const a = big ? Math.random() * Math.PI - Math.PI : Math.random() * Math.PI * 2, v = (big ? 5 : 2.4) + Math.random() * (big ? 6 : 3)
      return { x: x - r.left, y: y - r.top, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (big ? 3 : 1), s: 3 + Math.random() * 4, c: cols[(Math.random() * cols.length) | 0], rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, life: 1 }
    })
    let last = 0
    tasks.add({
      step(now) {
        const dt = last ? Math.min(2.5, (now - last) / 16.7) : 1; last = now
        g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, r.width, r.height)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vy += 0.22 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= (big ? 0.009 : 0.025) * dt
          if (p.y > r.height + 20) p.life = 0
          if (p.life <= 0) continue
          alive++
          g.globalAlpha = Math.min(1, p.life * 1.6); g.fillStyle = p.c
          g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.66); g.restore()
        }
        return alive > 0
      },
      end() { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, fxCanvas.width, fxCanvas.height) }
    })
    kick()
  }

  // ───────────────────────── model ─────────────────────────
  const blocks = new Map() // id -> block
  let seeded = false
  let sel = todayKey()
  let today = sel
  let loaded = false
  const st = ctx.state || {}
  const dayBlocks = (k) => [...blocks.values()].filter((b) => b.day === k).sort((a, b) => a.s - b.s || b.d - a.d)
  const plannedMin = (k) => dayBlocks(k).reduce((a, b) => a + b.d, 0)

  const clean = (b) => { const o = { id: b.id, day: b.day, s: b.s, d: b.d, t: b.t, c: b.c, done: !!b.done, at: b.at }; if (b.sample) o.sample = true; return o }
  let warned = 0
  const failSave = () => { if (Date.now() - warned > 4000) { warned = Date.now(); toast('Couldn’t save — check your connection', null) } }
  async function put(b) {
    blocks.set(b.id, b)
    try { const ok = await ctx.store.put('block:' + b.id, clean(b)); if (ok === false) failSave() } catch { failSave() }
  }
  async function del(id) {
    blocks.delete(id)
    try { await ctx.store.delete('block:' + id) } catch { failSave() }
  }

  // Example day: anchored so the current block sits under the now-line.
  const SAMPLE = [
    [-150, 45, 'Morning run', 'health', true],
    [-90, 30, 'Inbox & standup', 'meet', true],
    [-30, 120, 'Deep work: Q4 proposal', 'work', false],
    [90, 15, 'Coffee break', 'rest', false],
    [120, 60, 'Lunch with Sam', 'life', false],
    [195, 45, 'Design review', 'meet', false],
    [255, 60, 'Spanish lesson', 'learn', false],
    [345, 60, 'Gym — legs', 'health', false],
    [420, 30, 'Read 20 pages', 'learn', false]
  ]
  function sampleFor(k) {
    const isToday = k === todayKey()
    const anchor = isToday ? clamp(Math.floor(nowMin() / 30) * 30, 9 * 60, 19 * 60) : 10 * 60
    return SAMPLE.map(([o, d, t, c, done]) => ({ id: uid() + Math.random().toString(36).slice(2, 5), day: k, s: anchor + o, d, t, c, done: isToday ? done : false, at: Date.now(), sample: true }))
      .filter((b) => b.s >= 0 && b.s + b.d <= 1440)
  }

  // ───────────────────────── render ─────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    clearTimeout(toastT)
    undoFn = undo
    toastEl.querySelector('span').textContent = msg
    toastEl.classList.toggle('nb', !undo)
    toastEl.classList.add('on')
    toastT = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 5000 : 2600)
  }

  function rangeOf(list) {
    // from the first block (or 8 AM), and an hour before now on today — whichever is earliest
    let start = 8 * 60
    if (list.length) start = Math.min(start, Math.floor(list[0].s / 60) * 60)
    if (sel === today) start = Math.min(start, Math.max(0, Math.floor(nowMin() / 60) * 60 - 60))
    return { start, end: 1440 }
  }

  function layoutCols(list) {
    const out = new Map()
    let cluster = [], end = -1
    const flush = () => {
      const cols = []
      for (const b of cluster) {
        let i = cols.findIndex((e) => e <= b.s)
        if (i < 0) { i = cols.length; cols.push(0) }
        cols[i] = b.s + b.d
        out.set(b.id, { col: i })
      }
      for (const b of cluster) out.get(b.id).n = cols.length
      cluster = []
    }
    for (const b of list) {
      if (cluster.length && b.s >= end) { flush(); end = -1 }
      cluster.push(b); end = Math.max(end, b.s + b.d)
    }
    if (cluster.length) flush()
    return out
  }

  function currentAndNext(list, m) {
    const cur = list.filter((b) => b.s <= m && b.s + b.d > m).sort((a, b) => b.s - a.s)[0] || null
    const next = list.find((b) => b.s > m && (!cur || b.id !== cur.id)) || null
    return { cur, next }
  }

  function headerHTML() {
    const d = parseKey(sel)
    const diff = Math.round((d - parseKey(today)) / 864e5)
    const eb = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : fmtWeekday.format(d)
    const title = diff === 0 ? `${fmtShortWd.format(d)}, ${fmtMonthDay.format(d)}` : Math.abs(diff) === 1 ? `${fmtShortWd.format(d)}, ${fmtMonthShort.format(d)}` : fmtMonthShort.format(d)
    return `<div class="hd"><div class="t"><span class="eyebrow">${esc(eb)}</span><h1>${esc(title)}</h1></div>
<div class="nav">${diff !== 0 ? '<button class="pill press" data-act="today">Today</button>' : ''}<button class="ib press" data-act="prev" aria-label="Previous day">${ic(I.left)}</button><button class="ib press" data-act="next" aria-label="Next day">${ic(I.right)}</button></div></div>`
  }

  function weekHTML() {
    const d = parseKey(sel)
    const s0 = addDays(d, -d.getDay())
    let h = '<div class="week">'
    for (let i = 0; i < 7; i++) {
      const di = addDays(s0, i), k = keyOf(di)
      const load = clamp(plannedMin(k) / 480, 0, 1)
      h += `<button class="wd press ${k === sel ? 'sel' : ''} ${k === today ? 'today' : ''}" data-act="day" data-k="${k}" aria-label="${esc(fmtWeekday.format(di) + ' ' + fmtMonthDay.format(di))}"><span>${esc(fmtNarrow.format(di))}</span><b>${di.getDate()}</b><i><u style="width:${Math.round(load * 100)}%"></u></i></button>`
    }
    return h + '</div>'
  }

  function ribbonHTML(list, m) {
    const segs = list.map((b) => `<div class="seg ${b.done ? 'dn' : ''}" style="left:${(b.s / 14.4).toFixed(2)}%;width:${Math.max(0.5, b.d / 14.4).toFixed(2)}%;--c:${cc(b.c)}"></div>`).join('')
    const tk = [0, 360, 720, 1080, 1440].map((t, i) => `<span class="tk" style="left:${t / 14.4}%;${i === 4 ? 'transform:translateX(-100%)' : ''}">${['12a', '6a', '12p', '6p', '12a'][i]}</span>`).join('')
    return `<div class="rib" data-act="rib" aria-label="Jump to a time"><div class="trk">${segs}</div>${m != null ? `<div class="nm" style="left:${(m / 14.4).toFixed(2)}%"></div>` : ''}${tk}</div>`
  }

  function nowCardHTML(list) {
    const isToday = sel === today
    const planned = list.reduce((a, b) => a + b.d, 0)
    const done = list.filter((b) => b.done).length
    const stats = list.length ? `<div class="stats"><span class="stat">${ic(I.clock)}${fmtDur(planned)} planned</span><span class="stat">${ic(I.check)}${done} of ${list.length} done</span></div>` : ''
    if (!isToday) {
      const first = list[0], last = list.reduce((a, b) => Math.max(a, b.s + b.d), 0)
      const t = list.length ? `${list.length} ${list.length === 1 ? 'block' : 'blocks'} · ${fmtDur(planned)}` : 'A blank day'
      const s = list.length ? `${fmtRange(first.s, last)}` : 'Tap any hour below to plan it'
      return `<div class="now-card calm"><div class="nc-top"><span>Plan</span></div><div class="nc-t">${esc(t)}</div><div class="nc-s">${esc(s)}</div>${list.length ? ribbonHTML(list, null) : ''}${stats}</div>`
    }
    const m = nowMin()
    const { cur, next } = currentAndNext(list, m)
    let t, s, bar = ''
    if (cur) {
      const left = cur.s + cur.d - m
      t = cur.t
      s = `${fmtDur(Math.max(1, Math.ceil(left)))} left · until ${fmtT(cur.s + cur.d)}`
      bar = `<div class="bar"><u style="width:${(clamp((m - cur.s) / cur.d, 0, 1) * 100).toFixed(1)}%"></u></div>`
    } else if (next) {
      t = 'Free time'
      s = `Until ${fmtT(next.s)} · ${fmtDur(Math.ceil(next.s - m))} to yourself`
    } else if (list.length) {
      t = 'All wrapped up'
      s = 'Nothing else planned today'
    } else {
      t = 'Wide open'
      s = 'Nothing planned yet — make it count'
    }
    const nx = next ? `<div class="nc-next"><span class="dot" style="--c:${cc(next.c)}"></span><span class="nt"><small>Next</small>${esc(next.t)}</span><em>${esc(fmtIn(next.s - m))}</em></div>` : ''
    return `<div class="now-card"><div class="nc-top"><span class="live"></span><span class="grow">Now</span><span class="clk">${esc(fmtT(Math.floor(m)))}</span></div><div class="nc-t">${esc(t)}</div><div class="nc-s">${esc(s)}</div>${bar}${ribbonHTML(list, m)}${nx}${stats}</div>`
  }

  function miniHTML(list) {
    const m = sel === today ? nowMin() : -1
    const cur = m >= 0 ? currentAndNext(list, m).cur : null
    const up = list.filter((b) => b.s + b.d > m && !b.done && b !== cur).slice(0, app.clientHeight && app.clientHeight < 360 ? 2 : 3)
    if (!up.length) return '<div class="mini"></div>'
    return `<div class="mini">${up.map((b) => `<div class="mrow" style="--c:${cc(b.c)}"><i></i><span>${esc(b.t)}</span><em>${esc(fmtT(b.s))}</em></div>`).join('')}</div>`
  }

  function prevPlanDay() {
    for (let i = 1; i <= 14; i++) {
      const k = keyOf(addDays(parseKey(sel), -i))
      if (dayBlocks(k).some((b) => !b.sample)) return k
    }
    for (let i = 1; i <= 14; i++) { const k = keyOf(addDays(parseKey(sel), -i)); if (dayBlocks(k).length) return k }
    return null
  }

  function bannersHTML(list) {
    if (!list.length) {
      const src = prevPlanDay()
      const lab = src ? (Math.round((parseKey(sel) - parseKey(src)) / 864e5) === 1 ? 'yesterday' : fmtWeekday.format(parseKey(src))) : ''
      return `<div class="empty"><b>${sel === today ? 'Nothing planned today' : 'Nothing planned yet'}</b><p>Tap an hour on the timeline, or start from something.</p><div class="acts">
${src ? `<button class="cta press" data-act="copy" data-k="${src}">${ic(I.copy)}Copy ${esc(lab)}</button>` : ''}
<button class="${src ? 'ghost' : 'cta'} press" data-act="example">${ic(I.spark)}Try an example day</button></div></div>`
    }
    if (list.some((b) => b.sample)) {
      return `<div class="banner">${ic(I.spark)}<div class="bt">These are example blocks<small>Tap empty time to add · hold a block to move it</small></div><button class="pill press" data-act="clear-ex">Clear</button></div>`
    }
    if (!st.hintDone) return '<div class="hint">Tap empty time to add · hold a block to move it · drag its bottom edge to resize</div>'
    return ''
  }

  let range = { start: 360, end: 1440 }
  function timelineHTML(list) {
    range = rangeOf(list)
    const hours = (range.end - range.start) / 60
    let h = `<div class="tl" style="height:${hours * H + 12}px">`
    for (let i = 0; i <= hours; i++) h += `<div class="hr" style="top:${i * H}px">${esc(fmtH(range.start + i * 60))}</div>`
    h += `<div class="lane" style="height:${hours * H}px">`
    if (sel === today) h += `<div class="past" style="height:${Math.max(0, (nowMin() - range.start) * PX)}px"></div>`
    else if (sel < today) h += '<div class="past" style="height:100%"></div>'
    const cols = layoutCols(list)
    const m = sel === today ? nowMin() : -1
    for (const b of list) h += blockHTML(b, cols.get(b.id), m)
    h += '</div>'
    if (sel === today) h += `<div class="now" style="top:${(nowMin() - range.start) * PX}px"><div class="ln"></div><div class="dt"></div><div class="lb">${esc(fmtT(Math.floor(nowMin())).replace(SUFFIX, ''))}</div></div>`
    h += '<div class="ghostt"></div></div>'
    return h
  }

  function blockGeom(b, lay) {
    const top = (b.s - range.start) * PX + 1
    const hgt = Math.max(22, b.d * PX - 3)
    const n = lay?.n || 1, c = lay?.col || 0
    return { top, hgt, left: `calc(${(c / n) * 100}% + ${c ? 2 : 4}px)`, width: `calc(${100 / n}% - ${n > 1 ? 6 : 8}px)` }
  }
  function blockHTML(b, lay, m) {
    const g = blockGeom(b, lay)
    const tiny = g.hgt < 40, tall = g.hgt >= 64
    const cur = m >= 0 && b.s <= m && b.s + b.d > m && !b.done
    const narrow = (lay?.n || 1) > 1
    const meta = tiny || (narrow && !tall) ? fmtT(b.s) : `${fmtRange(b.s, b.s + b.d)}${b.d >= 45 ? ' · ' + fmtDur(b.d) : ''}`
    return `<div class="blk ${tiny ? 'tiny' : ''} ${tall ? 'tall' : ''} ${narrow ? 'narrow' : ''} ${b.done ? 'done' : ''} ${cur ? 'cur' : ''}" data-id="${b.id}" style="--c:${cc(b.c)};top:${g.top}px;height:${g.hgt}px;left:${g.left};width:${g.width}">
${b.sample && !tiny && (lay?.n || 1) === 1 ? `<div class="bt hx"><span class="tt">${esc(b.t)}</span><span class="ex">Example</span></div>` : `<div class="bt">${esc(b.t)}</div>`}<div class="bm">${esc(meta)}</div>
<button class="bk" data-act="done" aria-label="${b.done ? 'Mark not done' : 'Mark done'}"><i>${ic(I.check)}</i></button>${g.hgt >= (narrow ? 84 : 56) ? '<div class="rz" aria-hidden="true"><i></i></div>' : ''}</div>`
  }

  let tlEl = null
  function renderAll(anim = false) {
    if (!loaded) return
    today = todayKey()
    const list = dayBlocks(sel)
    const st0 = scroller.scrollTop
    scroller.innerHTML = headerHTML() + weekHTML() + nowCardHTML(list) + miniHTML(list) + bannersHTML(list) + `<div class="tlwrap">${timelineHTML(list)}</div>`
    tlEl = scroller.querySelector('.tl')
    fitTitle()
    scroller.scrollTop = st0
    if (anim && !reduced) scroller.querySelectorAll('.blk').forEach((el, i) => { el.style.animationDelay = `${Math.min(i, 10) * 35}ms`; el.classList.add('enter') })
    updateJump()
  }
  function fitTitle() {
    // long months ("Wed, September 30") or the Today pill must never ellipsize the date
    const h1 = scroller.querySelector('.hd h1'); if (!h1) return
    h1.style.fontSize = ''
    let fs = parseFloat(getComputedStyle(h1).fontSize) || 32
    while (h1.scrollWidth > h1.clientWidth + 1 && fs > 20) { fs -= 2; h1.style.fontSize = fs + 'px' }
  }
  function lightTick() {
    // minute tick: only the parts that move with time
    if (!loaded || g) return
    if (todayKey() !== today) { const was = sel === today; today = todayKey(); if (was) sel = today; renderAll(false); return }
    if (sel !== today) return
    const list = dayBlocks(sel)
    const card = scroller.querySelector('.now-card')
    if (card) { const t = document.createElement('div'); t.innerHTML = nowCardHTML(list); card.replaceWith(t.firstElementChild) }
    const mini = scroller.querySelector('.mini')
    if (mini) { const t = document.createElement('div'); t.innerHTML = miniHTML(list); mini.replaceWith(t.firstElementChild) }
    const now = scroller.querySelector('.now'), past = scroller.querySelector('.past')
    if (now) { now.style.top = `${(nowMin() - range.start) * PX}px`; now.querySelector('.lb').textContent = fmtT(Math.floor(nowMin())).replace(SUFFIX, '') }
    if (past) past.style.height = `${Math.max(0, (nowMin() - range.start) * PX)}px`
    const m = nowMin()
    scroller.querySelectorAll('.blk').forEach((el) => { const b = blocks.get(el.dataset.id); if (b) el.classList.toggle('cur', !b.done && b.s <= m && b.s + b.d > m) })
    updateJump()
  }

  const tlTop = () => (tlEl ? tlEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop : 0)
  const yOfMin = (m) => tlTop() + (m - range.start) * PX
  function scrollToMin(m, smooth, soft) {
    if (!tlEl || app.classList.contains('compact')) { scroller.scrollTop = 0; return }
    // soft: leave the page at the top when that minute is already comfortably on screen
    if (soft && yOfMin(m) < scroller.clientHeight - 140) { scroller.scrollTop = 0; return }
    const y = yOfMin(m) - scroller.clientHeight * (soft ? 0.55 : 0.32)
    try { scroller.scrollTo({ top: Math.max(0, y), behavior: smooth && !reduced ? 'smooth' : 'auto' }) } catch { scroller.scrollTop = Math.max(0, y) }
  }
  function updateJump() {
    if (!tlEl || sel !== today || app.classList.contains('compact')) { jumpBtn.classList.remove('on'); return }
    const y = yOfMin(nowMin())
    const vis = y > scroller.scrollTop + 20 && y < scroller.scrollTop + scroller.clientHeight - 20
    jumpBtn.classList.toggle('on', !vis && scroller.scrollTop + scroller.clientHeight > tlTop() + 40)
  }
  scroller.addEventListener('scroll', updateJump, { passive: true })

  function selectDay(k, smooth = true) {
    sel = k
    renderAll(true)
    const list = dayBlocks(sel)
    if (!list.length) scroller.scrollTop = 0
    else if (sel === today) scrollToMin(nowMin(), smooth, true)
    else scrollToMin(list[0].s, smooth, true)
  }

  // ───────────────────────── minute ticker ─────────────────────────
  let tickT = 0
  const schedule = () => { clearTimeout(tickT); const n = new Date(); tickT = setTimeout(() => { lightTick(); schedule() }, (60 - n.getSeconds()) * 1000 - n.getMilliseconds() + 30) }
  const unPause = ctx.onPause?.(() => { clearTimeout(tickT); tickT = 0; stopLoop() })
  const unResume = ctx.onResume?.(() => { lightTick(); schedule(); kick() })
  cleanups.push(() => { clearTimeout(tickT); clearTimeout(toastT); try { unPause?.() } catch {} try { unResume?.() } catch {} })
  const unTheme = ctx.onThemeChange?.(() => { applyVars(); renderAll(false) })
  cleanups.push(() => { try { unTheme?.() } catch {} })

  // ───────────────────────── actions ─────────────────────────
  async function toggleDone(id, el) {
    const b = blocks.get(id); if (!b) return
    const nb = { ...b, done: !b.done }
    put(nb)
    if (el) {
      el.classList.toggle('done', nb.done)
      el.classList.remove('cur')
      if (nb.done) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop') }
      const bk = el.querySelector('.bk')
      if (nb.done && bk) { const r = bk.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height / 2, false) }
    }
    try { navigator.vibrate?.(8) } catch {}
    const list = dayBlocks(sel)
    if (nb.done && list.length > 1 && list.every((x) => x.done)) {
      setTimeout(() => { const r = app.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height * 0.35, true); toast('Day complete — every block done', null) }, 250)
    }
    setTimeout(() => { if (!g) { const c = scroller.querySelector('.now-card'); if (c) { const t = document.createElement('div'); t.innerHTML = nowCardHTML(dayBlocks(sel)); c.replaceWith(t.firstElementChild) } } }, 300)
  }

  function freeSlot(from, d) {
    const list = dayBlocks(sel)
    let s = from
    for (let guard = 0; guard < 96; guard++) {
      const hit = list.find((b) => b.s < s + d && b.s + b.d > s)
      if (!hit) break
      s = Math.ceil((hit.s + hit.d) / 15) * 15
    }
    return clamp(s, 0, 1440 - d)
  }

  async function addExamples() {
    const list = sampleFor(sel)
    await Promise.all(list.map((b) => put(b)))
    renderAll(true)
    if (sel === today) scrollToMin(nowMin(), true)
    else scrollToMin(list[0].s + 60, true)
  }
  async function clearExamples() {
    const ids = dayBlocks(sel).filter((b) => b.sample).map((b) => b.id)
    const els = ids.map((id) => scroller.querySelector(`.blk[data-id="${id}"]`)).filter(Boolean)
    els.forEach((el) => { el.style.opacity = '0'; el.style.transform = 'scale(.96)' })
    await new Promise((r) => setTimeout(r, reduced ? 0 : 220))
    await Promise.all(ids.map((id) => del(id)))
    renderAll(false)
    scroller.scrollTop = 0
  }
  async function copyFrom(src) {
    const list = dayBlocks(src).filter((b) => !b.sample)
    const use = list.length ? list : dayBlocks(src)
    await Promise.all(use.map((b) => put({ ...b, id: uid() + Math.random().toString(36).slice(2, 5), day: sel, done: false, at: Date.now(), sample: false })))
    renderAll(true)
    toast(`Copied ${use.length} ${use.length === 1 ? 'block' : 'blocks'}`, null)
    scrollToMin(use[0].s + 60, true)
  }

  app.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]')
    if (!t || !app.contains(t)) return
    const a = t.dataset.act
    if (a === 'done') { e.stopPropagation(); const el = t.closest('.blk'); toggleDone(el.dataset.id, el); return }
    if (a === 'prev') return selectDay(keyOf(addDays(parseKey(sel), -1)))
    if (a === 'next') return selectDay(keyOf(addDays(parseKey(sel), 1)))
    if (a === 'today') return selectDay(todayKey())
    if (a === 'day') return t.dataset.k !== sel && selectDay(t.dataset.k)
    if (a === 'jump') return scrollToMin(nowMin(), true)
    if (a === 'example') return addExamples()
    if (a === 'clear-ex') return clearExamples()
    if (a === 'copy') return copyFrom(t.dataset.k)
    if (a === 'undo') { const f = undoFn; undoFn = null; toastEl.classList.remove('on'); f?.(); return }
    if (a === 'new') {
      const base = sel === today ? Math.ceil(nowMin() / 15) * 15 : 9 * 60
      return openSheet(null, { s: freeSlot(clamp(base, 0, 1380), 60), d: 60 })
    }
    if (a === 'rib') {
      const r = t.getBoundingClientRect()
      const m = clamp(((e.clientX - r.left) / r.width) * 1440, 0, 1440)
      return scrollToMin(Math.max(m, range.start), true)
    }
  })

  // ───────────────────────── timeline gestures ─────────────────────────
  // Touch: hold 380 ms on a block to lift it (moving earlier = a normal scroll), grip = resize at
  // once, tap = edit, tap on empty time = new block there. Mouse: press-and-move drags directly.
  let g = null, lastTouch = 0
  const SNAP = 15
  function gStart(target, x, y, kind) {
    if (layer.classList.contains('show')) return false
    const blk = target.closest('.blk'), lane = target.closest('.lane')
    if (target.closest('.bk') || !lane) return false
    const base = { x0: x, y0: y, x, y, st0: scroller.scrollTop, kind, moved: false }
    if (blk) {
      const b = blocks.get(blk.dataset.id); if (!b) return false
      g = { ...base, el: blk, b, s: b.s, d: b.d, mode: target.closest('.rz') ? 'resize' : 'press' }
      if (g.mode === 'resize') { lift(); return true }
      if (kind === 'touch') g.timer = setTimeout(() => { if (g && g.mode === 'press' && !g.moved) { g.mode = 'drag'; lift() } }, 380)
      return true
    }
    g = { ...base, mode: 'lane', laneTop: lane.getBoundingClientRect().top }
    return true
  }
  function lift() {
    g.el.classList.add('lift')
    tlEl?.classList.add('dragging')
    try { navigator.vibrate?.(10) } catch {}
    showGhost()
    tasks.add(autoScroll); kick()
  }
  function showGhost() {
    const gh = tlEl?.querySelector('.ghostt'); if (!gh || !g?.b) return
    const m = g.mode === 'resize' ? g.s + g.d : g.s
    gh.style.top = `${(m - range.start) * PX}px`
    gh.textContent = fmtT(m).replace(SUFFIX, '')
  }
  function applyDrag() {
    const dyPx = g.y - g.y0 + (scroller.scrollTop - g.st0)
    const dm = Math.round(dyPx / PX / SNAP) * SNAP
    if (g.mode === 'drag') {
      g.s = clamp(g.b.s + dm, range.start, 1440 - g.b.d)
      g.el.classList.add('mv')
      g.el.style.top = `${(g.s - range.start) * PX + 1}px`
    } else {
      g.d = clamp(g.b.d + dm, SNAP, 1440 - g.b.s)
      g.el.style.height = `${Math.max(22, g.d * PX - 3)}px`
    }
    const bm = g.el.querySelector('.bm')
    if (bm) bm.textContent = g.el.classList.contains('tiny') ? fmtT(g.s) : `${fmtRange(g.s, g.s + g.d)} · ${fmtDur(g.d)}`
    showGhost()
  }
  const autoScroll = {
    step() {
      if (!g || (g.mode !== 'drag' && g.mode !== 'resize')) return false
      const r = scroller.getBoundingClientRect()
      const edge = 70
      let v = 0
      if (g.y < r.top + edge) v = -((r.top + edge - g.y) / edge) * 12
      else if (g.y > r.bottom - edge) v = ((g.y - (r.bottom - edge)) / edge) * 12
      if (v) { const before = scroller.scrollTop; scroller.scrollTop += v; if (scroller.scrollTop !== before) applyDrag() }
      return true
    }
  }
  function gMove(x, y, e) {
    if (!g) return
    g.x = x; g.y = y
    const far = Math.hypot(x - g.x0, y - g.y0) > 8
    if (g.mode === 'press' || g.mode === 'lane') {
      if (!far) return
      if (g.mode === 'press' && g.kind === 'mouse') { g.mode = 'drag'; lift() } else { clearTimeout(g.timer); g = null; return }
    }
    g.moved = true
    if (e?.cancelable) e.preventDefault()
    applyDrag()
  }
  function gEnd(cancel) {
    if (!g) return
    const cur = g; g = null
    clearTimeout(cur.timer)
    tasks.delete(autoScroll)
    tlEl?.classList.remove('dragging')
    if (cancel) { renderAll(false); return }
    if (cur.mode === 'press') return openSheet(cur.b)
    if (cur.mode === 'lane') {
      const m = range.start + (cur.y - cur.laneTop) / PX
      const s = clamp(Math.floor(m / 30) * 30, 0, 1440 - 30)
      return openSheet(null, { s, d: 60 })
    }
    cur.el.classList.remove('lift', 'mv')
    if (cur.s !== cur.b.s || cur.d !== cur.b.d) {
      put({ ...cur.b, s: cur.s, d: cur.d })
      if (!st.hintDone) { st.hintDone = true; try { ctx.setState({ hintDone: true }) } catch {} }
    }
    renderAll(false)
  }
  const onTS = (e) => {
    lastTouch = Date.now()
    if (e.touches.length > 1) { if (g) gEnd(true); return }
    const t = e.touches[0]
    if (gStart(e.target, t.clientX, t.clientY, 'touch') && g?.mode === 'resize' && e.cancelable) e.preventDefault()
  }
  const onTM = (e) => { if (!g) return; const t = e.touches[0]; gMove(t.clientX, t.clientY, e); if (g && (g.mode === 'drag' || g.mode === 'resize') && e.cancelable) e.preventDefault() }
  const onTE = (e) => { lastTouch = Date.now(); if (!g) return; if (g.mode === 'press' || g.mode === 'lane' || g.mode === 'drag' || g.mode === 'resize') { if (e.cancelable && (g.mode === 'press' || g.mode === 'lane')) e.preventDefault() } gEnd(e.type === 'touchcancel' && (g?.mode === 'press' || g?.mode === 'lane')) }
  const onMM = (e) => gMove(e.clientX, e.clientY, e)
  const onMU = () => { window.removeEventListener('mousemove', onMM); window.removeEventListener('mouseup', onMU); gEnd(false) }
  const onMD = (e) => {
    if (e.button !== 0 || Date.now() - lastTouch < 800) return
    if (gStart(e.target, e.clientX, e.clientY, 'mouse')) {
      if (g?.mode === 'resize') e.preventDefault()
      window.addEventListener('mousemove', onMM); window.addEventListener('mouseup', onMU)
    }
  }
  scroller.addEventListener('touchstart', onTS, { passive: false })
  scroller.addEventListener('touchmove', onTM, { passive: false })
  scroller.addEventListener('touchend', onTE, { passive: false })
  scroller.addEventListener('touchcancel', onTE, { passive: false })
  scroller.addEventListener('mousedown', onMD)
  cleanups.push(() => { window.removeEventListener('mousemove', onMM); window.removeEventListener('mouseup', onMU) })

  // ───────────────────────── edit sheet ─────────────────────────
  const SUGS = [['Deep work', 'work'], ['Meeting', 'meet'], ['Lunch', 'life'], ['Workout', 'health'], ['Email', 'work'], ['Study', 'learn'], ['Break', 'rest'], ['Call', 'meet']]
  const DURS = [15, 30, 45, 60, 90, 120, 180, 240]
  let draft = null, editId = null, closeT = 0
  const parseTime = (v) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(v || '')); return m ? clamp(+m[1] * 60 + +m[2], 0, 1439) : null }
  const timeVal = (m) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`
  function overlapText() {
    const hit = dayBlocks(sel).find((b) => b.id !== editId && b.s < draft.s + draft.d && b.s + b.d > draft.s)
    return hit ? `Overlaps “${hit.t.length > 18 ? hit.t.slice(0, 17) + '…' : hit.t}”` : ''
  }
  function sheetHTML() {
    const ov = overlapText()
    const end = Math.min(1440, draft.s + draft.d)
    return `<div class="shd"><b>${editId ? 'Edit block' : 'New block'}</b>${editId ? `<button class="ib del press" data-s="del" aria-label="Delete block">${ic(I.trash)}</button>` : ''}<button class="ib press" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<input class="tin" type="text" inputmode="text" enterkeyhint="done" autocomplete="off" autocapitalize="sentences" maxlength="80" placeholder="What’s the plan?" aria-label="Title" value="${esc(draft.t)}">
${editId ? '' : `<div class="sugs">${SUGS.map(([t, c]) => `<button class="sug press" data-s="sug" data-t="${esc(t)}" data-c="${c}" style="--c:${cc(c)}" ${draft.t === t ? 'aria-pressed="true"' : ''}><i></i>${esc(t)}</button>`).join('')}</div>`}
<div class="lbl"><span>Starts</span><em class="${ov ? 'warn' : ''}">${esc(ov || fmtRange(draft.s, end))}</em></div>
<div class="trow"><button class="stp press" data-s="m15" aria-label="15 minutes earlier">−15</button><label class="tbox"><span>${esc(fmtT(draft.s))}</span>${ic(I.clock)}<input class="tim" type="time" step="300" value="${timeVal(draft.s)}" aria-label="Start time"></label><button class="stp press" data-s="p15" aria-label="15 minutes later">+15</button></div>
<div class="lbl"><span>Duration</span><em>${esc(fmtDur(draft.d))}</em></div>
<div class="durs">${DURS.map((d) => `<button class="press ${d === draft.d ? 'on' : ''}" data-s="dur" data-d="${d}">${fmtDur(d)}</button>`).join('')}</div>
<div class="lbl"><span>Color</span></div>
<div class="cats">${CATS.map((c) => `<button class="press ${c.k === draft.c ? 'on' : ''}" data-s="cat" data-c="${c.k}" style="--c:${cc(c.k)}"><i></i>${esc(c.name)}</button>`).join('')}</div>
<div class="sact">${editId ? `<button class="dn press ${draft.done ? 'on' : ''}" data-s="done">${ic(I.check)}${draft.done ? 'Done' : 'Mark done'}</button>` : ''}<button class="save press" data-s="save" ${draft.t.trim() ? '' : 'disabled'}>${editId ? 'Save' : 'Add block'}</button></div>`
  }
  function refreshSheet() {
    const inp = sbody.querySelector('.tin')
    const focused = document.activeElement === inp
    const pos = inp ? inp.selectionStart : 0
    const sx = sbody.querySelector('.sugs')?.scrollLeft || 0
    sbody.innerHTML = sheetHTML()
    const s2 = sbody.querySelector('.sugs'); if (s2) s2.scrollLeft = sx
    if (focused) { const i2 = sbody.querySelector('.tin'); i2.focus(); try { i2.setSelectionRange(pos, pos) } catch {} }
  }
  function openSheet(b, preset) {
    clearTimeout(closeT)
    editId = b ? b.id : null
    draft = b ? { t: b.t, s: b.s, d: b.d, c: b.c, done: !!b.done } : { t: '', s: preset.s, d: preset.d, c: 'work', done: false }
    sbody.innerHTML = sheetHTML()
    panel.style.transform = ''
    layer.classList.add('show')
    void layer.offsetWidth
    layer.classList.add('open')
    layer.setAttribute('aria-label', editId ? 'Edit block' : 'New block')
    if (!b) setTimeout(() => { try { if (layer.classList.contains('open')) sbody.querySelector('.tin')?.focus({ preventScroll: true }) } catch {} }, 360)
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    try { document.activeElement?.blur?.() } catch {}
    layer.classList.remove('open')
    panel.style.transform = ''
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, reduced ? 0 : 340)
  }
  async function saveSheet() {
    const t = draft.t.trim().slice(0, 80)
    if (!t) return
    const s = clamp(draft.s, 0, 1440 - SNAP), d = clamp(draft.d, 5, 1440 - s)
    const old = editId ? blocks.get(editId) : null
    const nb = old ? { ...old, t, s, d, c: draft.c, done: draft.done, sample: old.sample && old.t === t ? old.sample : false } : { id: uid(), day: sel, s, d, t, c: draft.c, done: false, at: Date.now() }
    closeSheet()
    await put(nb)
    renderAll(false)
    if (!old) {
      const el = scroller.querySelector(`.blk[data-id="${nb.id}"]`)
      if (el && !reduced) el.classList.add('enter')
      const y = yOfMin(nb.s)
      if (y < scroller.scrollTop + 60 || y > scroller.scrollTop + scroller.clientHeight - 120) scrollToMin(nb.s, true)
    }
  }
  sbody.addEventListener('input', (e) => {
    if (e.target.classList.contains('tin')) {
      draft.t = e.target.value
      const sv = sbody.querySelector('[data-s=save]'); if (sv) sv.disabled = !draft.t.trim()
    }
  })
  sbody.addEventListener('change', (e) => {
    if (e.target.classList.contains('tim')) { const m = parseTime(e.target.value); if (m != null) { draft.s = m; draft.d = Math.min(draft.d, 1440 - m); refreshSheet() } }
  })
  sbody.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList.contains('tin')) { e.preventDefault(); saveSheet() } })
  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]'); if (!b) return
    const a = b.dataset.s
    if (a === 'close') return closeSheet()
    if (a === 'save') return saveSheet()
    if (a === 'sug') { draft.t = b.dataset.t; draft.c = b.dataset.c; return refreshSheet() }
    if (a === 'dur') { draft.d = Math.min(+b.dataset.d, 1440 - draft.s); return refreshSheet() }
    if (a === 'cat') { draft.c = b.dataset.c; return refreshSheet() }
    if (a === 'm15') { draft.s = clamp(Math.ceil(draft.s / 15) * 15 - 15, 0, 1440 - draft.d); return refreshSheet() }
    if (a === 'p15') { draft.s = clamp(Math.floor(draft.s / 15) * 15 + 15, 0, 1440 - draft.d); return refreshSheet() }
    if (a === 'done') { draft.done = !draft.done; return refreshSheet() }
    if (a === 'del') {
      const old = blocks.get(editId); closeSheet()
      if (!old) return
      del(old.id).then(() => renderAll(false))
      toast(`Deleted “${old.t.length > 22 ? old.t.slice(0, 21) + '…' : old.t}”`, () => { put(old).then(() => renderAll(false)) })
    }
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)

  // swipe the sheet down to dismiss (grab bar or header)
  let sw = null
  const swStart = (e) => {
    if (!e.target.closest('.grab') && !(e.target.closest('.shd') && !e.target.closest('button'))) return
    sw = { y0: e.touches[0].clientY, dy: 0, t0: Date.now() }
    panel.classList.add('drag')
  }
  const swMove = (e) => { if (!sw) return; sw.dy = Math.max(0, e.touches[0].clientY - sw.y0); panel.style.transform = `translateY(${sw.dy}px)`; if (e.cancelable) e.preventDefault() }
  const swEnd = () => {
    if (!sw) return
    const fast = sw.dy > 40 && Date.now() - sw.t0 < 250
    panel.classList.remove('drag')
    if (sw.dy > 110 || fast) closeSheet(); else panel.style.transform = ''
    sw = null
  }
  panel.addEventListener('touchstart', swStart, { passive: true })
  panel.addEventListener('touchmove', swMove, { passive: false })
  panel.addEventListener('touchend', swEnd)
  panel.addEventListener('touchcancel', swEnd)
  const onKey = (e) => { if (e.key === 'Escape') closeSheet() }
  window.addEventListener('keydown', onKey)
  cleanups.push(() => window.removeEventListener('keydown', onKey))

  // ───────────────────────── load ─────────────────────────
  function showError(msg) {
    scroller.innerHTML = `<div class="err"><b>Couldn’t load your plan</b><p>${esc(msg || 'Something went wrong.')}</p><button class="cta press" data-r="retry">Try again</button></div>`
    scroller.querySelector('[data-r=retry]').addEventListener('click', () => { scroller.innerHTML = '<div class="sk" style="height:62px;margin-top:40px"></div><div class="sk" style="height:150px;margin-top:14px;border-radius:24px"></div>'; load() })
  }
  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e?.message ? `${e.message}` : 'Check your connection and try again.'); return }
    blocks.clear()
    for (const r of rows || []) {
      if (r.key === 'meta') { seeded = !!r.value?.seeded; continue }
      if (!String(r.key).startsWith('block:')) continue
      const v = r.value
      if (!v || typeof v !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(v.day) || !Number.isFinite(v.s) || !Number.isFinite(v.d)) continue
      const b = { id: String(v.id || r.key.slice(6)), day: v.day, s: clamp(Math.round(v.s), 0, 1435), d: 0, t: String(v.t || 'Untitled').slice(0, 80), c: CAT[v.c] ? v.c : 'work', done: !!v.done, at: v.at || 0, sample: !!v.sample }
      b.d = clamp(Math.round(v.d), 5, 1440 - b.s)
      blocks.set(b.id, b)
    }
    loaded = true
    app.classList.add('ready')
    today = todayKey(); sel = today
    if (!seeded && !blocks.size) {
      seeded = true
      for (const b of sampleFor(today)) blocks.set(b.id, b)
      Promise.all([...blocks.values()].map((b) => ctx.store.put('block:' + b.id, clean(b)))).then(() => ctx.store.put('meta', { seeded: true })).catch(() => {})
    } else if (!seeded) {
      seeded = true
      Promise.resolve().then(() => ctx.store.put('meta', { seeded: true })).catch(() => {})
    }
    renderAll(true)
    if (dayBlocks(sel).length) scrollToMin(nowMin(), false, true)
    if (!ctx.paused) schedule()
  }
  await load()
}
