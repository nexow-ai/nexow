// nexow:mobile-ready
// One Line a Day — a five-year-diary in your pocket. Write one line for today on a ruled page,
// then read what you wrote on this same date in every other year, stacked like the pages of a
// line-a-day journal. A strip of recent days lets you fill in a missed one, "Surprise me" opens
// a random old page, and "Every line" is a searchable archive grouped by month.
//
// STORAGE (ctx.store — one key per day, so two devices never clobber each other)
//   l:<YYYY-MM-DD> -> { d: local calendar date, t: the line (≤ 200 chars, no newlines),
//                      at: ms of the last edit, sample?: true on the first-run examples }
//   meta           -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI conveniences only: draft (an unsent line { d, t }).
// Dates are LOCAL calendar days built with getFullYear/getMonth/getDate (DST safe).
// Nothing touches the network: every line lives in the widget's own storage.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('olw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  const timers = new Set()
  const setT = (f, ms) => { const id = setTimeout(() => { timers.delete(id); f() }, ms); timers.add(id); return id }
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }); timers.forEach((id) => clearTimeout(id)); timers.clear() })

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
    const tx0 = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: cranberry ink on warm paper, with a gold ribbon bookmark.
    const ac = dark ? '#ff7f9f' : '#b0234c'
    const gold = dark ? '#f0c56a' : '#c58a17'
    const bg = dark ? mix(bg0, '#1d1216', 0.55) : mix(bg0, '#f3ebdd', 0.85)
    const sf = dark ? mix(bg, '#ffffff', 0.05) : '#fffdf8'
    const tx = dark ? mix(tx0, '#f6e9ea', 0.35) : mix(tx0, '#2a1a1f', 0.45)
    PAL = { ac, gold, bg, sf, tx }
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.095) : mix('#f3ebdd', '#ffffff', 0.35),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.47),
      '--faint': mix(tx, bg, 0.7),
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#fffdf8', '#5a2a35', 0.12),
      '--ac': ac,
      '--gold': gold,
      '--ac-soft': dark ? mix(bg, ac, 0.18) : mix('#fffdf8', ac, 0.09),
      '--ac-ink': dark ? '#2a0f18' : '#ffffff',
      '--rule': dark ? 'rgba(160,180,220,.11)' : 'rgba(70,110,170,.16)',
      '--margin': dark ? 'rgba(255,127,159,.32)' : 'rgba(176,35,76,.28)',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(80,40,30,.06), 0 10px 28px rgba(80,40,30,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(40,18,24,.3)',
      '--mark': dark ? 'rgba(240,197,106,.28)' : 'rgba(240,190,70,.42)'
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
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || '')) && keyOf(parseKey(k)) === k
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayKey = () => keyOf(new Date())
  const shiftKey = (k, n) => keyOf(addDays(parseKey(k), n))
  const fmtWdL = new Intl.DateTimeFormat(LOC, { weekday: 'long' })
  const fmtWdS = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtMD = new Intl.DateTimeFormat(LOC, { month: 'long', day: 'numeric' })
  const fmtMDs = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtFull = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  const fmtMY = new Intl.DateTimeFormat(LOC, { month: 'long', year: 'numeric' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtMon1 = new Intl.DateTimeFormat(LOC, { month: 'narrow' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const MAX = 200
  const clean = (s) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').slice(0, MAX)
  const dayOfYear = (d) => Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(d.getFullYear(), 0, 1)) / 864e5) + 1
  const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
  const plural = (n, w) => `${nf.format(n)} ${w}${n === 1 ? '' : 's'}`
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    pen: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/>',
    shuffle: '<path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    back: '<path d="M14.5 6l-6 6 6 6"/>',
    flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.1 2.2-5.1 3.6-7.4.6 1.7 1.6 2.7 2.7 3.1-.2-2.9.9-5.6 3.2-7.5.3 3 3.5 5.6 3.5 10 0 4.6-2.8 8-6.5 8z"/>',
    env: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="M4 7l8 6 8-6"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>'
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'ol-app'
  app.innerHTML = `
<style>
#root.olw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.olw>#ol-app{overflow:hidden!important;min-height:0}
#ol-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#ol-app *{box-sizing:border-box}
#ol-app .serif{font-family:"New York",ui-serif,"Iowan Old Style","Palatino Linotype",Georgia,serif}
#root #ol-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s,background .2s,opacity .2s;user-select:none;-webkit-user-select:none}
#root #ol-app svg{max-height:none!important;max-width:none!important}
#root #ol-app h1,#root #ol-app h2,#root #ol-app h3,#root #ol-app p,#root #ol-app label{overflow-wrap:normal}
#root #ol-app :is(.round,.day,.keep,.ghost,.chip,.yr,.lt,.mrow,.cta,.err button,.back,.tile):active{transform:scale(.96)}
#ol-app .ic{width:20px;height:20px;flex:none}
#ol-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#ol-app .sk{background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:ol-sh 1.3s linear infinite}
/* header */
#ol-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#ol-app .hd .t{flex:1;min-width:0}
#ol-app .eyebrow{font-size:12.5px;font-weight:750;letter-spacing:.09em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ol-app h1{margin:3px 0 0;font-size:34px;line-height:1.05;font-weight:600;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ol-app .sub{display:flex;align-items:center;gap:6px;margin-top:6px;color:var(--mu);font-size:14px;font-weight:560;white-space:nowrap;overflow:hidden}
#ol-app .sub .ic{width:15px;height:15px;color:var(--gold)}
#ol-app .sub b{color:var(--tx);font-weight:750}
#root #ol-app .round{width:46px;height:46px;border-radius:23px;flex:none;display:grid;place-items:center;background:var(--sf);color:var(--ac);border:var(--border);box-shadow:var(--shadow);margin-bottom:2px}
#ol-app .round .ic{width:21px;height:21px}
/* banner */
#ol-app .banner{display:flex;align-items:center;gap:10px;margin-top:14px;padding:9px 9px 9px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600;animation:ol-in .45s both}
#ol-app .banner span{flex:1;min-width:0;line-height:1.3}
#root #ol-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none;box-shadow:var(--shadow);border:var(--border)}
/* day strip */
#ol-app .strip{display:flex;gap:6px;margin:14px -16px 0;padding:2px 16px 4px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;overscroll-behavior-x:contain;touch-action:pan-x;max-width:none!important;scroll-padding:0 16px}
#ol-app .strip::-webkit-scrollbar{display:none}
#root #ol-app .day{position:relative;flex:none;width:46px;height:62px;border-radius:16px;background:var(--sf);border:var(--border);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;line-height:1.1;box-shadow:var(--shadow)}
#ol-app .day small{font-size:11px;font-weight:700;color:var(--mu);text-transform:uppercase;letter-spacing:.04em}
#ol-app .day b{font-size:18px;font-weight:750}
#ol-app .day i{width:5px;height:5px;border-radius:50%;background:transparent;margin-top:2px}
#ol-app .day.has i{background:var(--ac)}
#ol-app .day.tod small{color:var(--ac)}
#root #ol-app .day.on{background:var(--ac);color:var(--ac-ink);box-shadow:0 6px 14px color-mix(in srgb,var(--ac) 35%,transparent)}
#ol-app .day.on small{color:inherit;opacity:.85}
#ol-app .day.on.has i{background:var(--ac-ink)}
/* the page */
#ol-app .page{position:relative;margin-top:12px;padding:16px 16px 12px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:ol-in .5s both}
#ol-app .page.flip{animation:ol-flip .5s cubic-bezier(.2,.8,.2,1) both}
#ol-app .ribbon{position:absolute;top:0;right:22px;width:18px;height:44px;background:var(--gold);clip-path:polygon(0 0,100% 0,100% 100%,50% 78%,0 100%);opacity:.95;transform-origin:top;animation:ol-rib .7s .15s cubic-bezier(.2,.8,.2,1) both}
#ol-app .ph{display:flex;align-items:baseline;gap:8px;padding-right:34px}
#ol-app .ph .pl{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);white-space:nowrap}
#ol-app .ph .pd{flex:1;min-width:0;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #ol-app .ruled{max-width:none!important}
#ol-app .ruled{position:relative;margin:10px -16px 0;padding:0 16px 0 46px;min-height:97px;background-image:repeating-linear-gradient(to bottom,transparent 0,transparent 31px,var(--rule) 31px,var(--rule) 32px);background-position:0 1px}
#ol-app .ruled::before{content:"";position:absolute;left:32px;top:-4px;bottom:0;width:1.5px;background:var(--margin)}
#root #ol-app .line{display:block;width:100%;white-space:normal;font-family:inherit;font-size:20px;line-height:32px;color:var(--tx);overflow-wrap:break-word;text-align:left;padding:0;min-height:96px;font-style:normal}
#ol-app .line.ink{animation:ol-ink 1s cubic-bezier(.4,.1,.2,1) both}
#root #ol-app textarea.in{display:block;width:100%;max-width:none!important;height:96px;min-height:96px;margin:0;padding:0;border:0;outline:0;resize:none;background:transparent;color:var(--tx);font-size:20px!important;line-height:32px;caret-color:var(--ac);overflow:hidden}
#ol-app textarea.in::placeholder{color:var(--faint);font-style:italic}
#ol-app .pf{display:flex;align-items:center;gap:10px;margin-top:8px;min-height:44px}
#ol-app .pf .meta{flex:1;min-width:0;display:flex;align-items:center;gap:8px;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ol-app .cnt{width:26px;height:26px;flex:none}
#ol-app .cnt circle{fill:none;stroke-width:3}
#ol-app .cnt .tr{stroke:var(--hair)}
#ol-app .cnt .fg{stroke:var(--ac);stroke-linecap:round;transition:stroke-dashoffset .2s,stroke .2s}
#ol-app .cnt.warn .fg{stroke:var(--gold)}
#root #ol-app .keep{height:44px;padding:0 20px;border-radius:22px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:15px;display:flex;align-items:center;gap:6px;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 30%,transparent)}
#root #ol-app .keep[disabled]{opacity:.4;box-shadow:none}
#root #ol-app .keep .ic{width:18px;height:18px}
#root #ol-app .chip{height:40px;padding:0 14px;border-radius:20px;background:var(--sf2);color:var(--tx);font-weight:700;font-size:14px;display:flex;align-items:center;gap:6px;flex:none}
#root #ol-app .chip .ic{width:16px;height:16px}
#root #ol-app .chip.ac{color:var(--ac)}
#root #ol-app .chip.sq{width:40px;padding:0;justify-content:center;color:var(--mu)}
#root #ol-app .chip.del{color:var(--ac);background:transparent;padding:0 10px}
#root #ol-app .back{display:flex;align-items:center;gap:4px;height:32px;padding:0 12px 0 6px;margin:12px 0 -4px;border-radius:16px;background:var(--ac-soft);color:var(--ac);font-weight:750;font-size:13.5px}
#root #ol-app .back .ic{width:16px;height:16px}
/* on this day */
#ol-app .sec{display:flex;align-items:flex-end;gap:10px;margin:24px 2px 0}
#ol-app .sec .tt{flex:1;min-width:0}
#ol-app .sec h2{margin:0;font-size:22px;font-weight:600;letter-spacing:-.005em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ol-app .sec small{display:block;margin-top:2px;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ol-app .years{position:relative;margin-top:10px}
#ol-app .years::before{content:"";position:absolute;left:31px;top:22px;bottom:22px;width:2px;border-radius:1px;background:linear-gradient(var(--ac-soft),var(--hair))}
#root #ol-app .yr{position:relative;display:flex;align-items:flex-start;gap:12px;width:100%;margin-top:8px;padding:12px 14px 12px 10px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:left;white-space:normal;animation:ol-in .5s both}
#ol-app .yr .yn{flex:none;width:44px;height:44px;border-radius:14px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac);font-weight:700;font-size:15px;letter-spacing:-.01em}
#ol-app .yr.none .yn{background:var(--sf2);color:var(--mu)}
#ol-app .yr .yb{flex:1;min-width:0}
#ol-app .yr .yk{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap;min-width:0}
#ol-app .yr .yk>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis}
#ol-app .yr .yk .ex{flex:none;margin-left:0}
#ol-app .yr .yt{display:block;font-family:"New York",ui-serif,"Iowan Old Style","Palatino Linotype",Georgia,serif;margin-top:3px;font-size:17px;line-height:1.38;overflow-wrap:break-word}
#ol-app .yr.none .yt{color:var(--faint);font-style:italic;font-size:15.5px}
#ol-app .ex{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:6px;background:var(--sf2);color:var(--mu);font-size:10.5px;font-weight:800;letter-spacing:.05em;vertical-align:1px}
#ol-app .future{display:flex;gap:12px;align-items:center;margin-top:10px;padding:14px;border-radius:20px;border:1.5px dashed var(--hair);color:var(--mu);font-size:14px;line-height:1.4}
#ol-app .future .ic{width:26px;height:26px;color:var(--gold)}
#ol-app .future b{color:var(--tx)}
/* stats */
#ol-app .card{margin-top:12px;padding:14px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:ol-in .5s both}
#ol-app .tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#ol-app .tile{padding:10px 10px 9px;border-radius:16px;background:var(--sf2);min-width:0}
#ol-app .tile b{display:block;font-size:24px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#ol-app .tile span{display:block;margin-top:1px;font-size:12px;color:var(--mu);font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ol-app .months{display:grid;grid-template-columns:repeat(12,1fr);gap:5px;align-items:end;height:74px;margin-top:14px}
#ol-app .mo{display:flex;flex-direction:column;align-items:center;gap:5px;height:100%;justify-content:flex-end}
#ol-app .mo .bar{position:relative;width:100%;max-width:18px;flex:1 1 auto;border-radius:6px;background:var(--sf2);overflow:hidden}
#ol-app .mo .bar i{position:absolute;left:0;right:0;bottom:0;border-radius:6px;background:linear-gradient(var(--ac),color-mix(in srgb,var(--ac) 60%,var(--gold)));transform-origin:bottom;animation:ol-grow .8s cubic-bezier(.2,.8,.2,1) both}
#ol-app .mo small{font-size:11px;font-weight:700;color:var(--mu)}
#ol-app .mo.cur small{color:var(--ac)}
#ol-app .mo.fut .bar{opacity:.45}
#ol-app .cap{margin-top:8px;font-size:12.5px;color:var(--mu);font-weight:600}
/* lately */
#ol-app .list{margin-top:10px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:ol-in .5s both}
#root #ol-app .lt{display:flex;gap:12px;align-items:baseline;width:100%;padding:13px 14px;text-align:left;white-space:normal;border-top:1px solid var(--hair);border-radius:0}
#root #ol-app .lt:first-child{border-top:0}
#ol-app .lt .ld{flex:none;width:68px;font-size:12px;font-weight:750;letter-spacing:.04em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#ol-app .lt .ld b{display:block;font-size:17px;color:var(--tx);letter-spacing:-.01em}
#ol-app .lt .lx{flex:1;min-width:0;font-size:16px;line-height:1.38;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#ol-app .more{display:flex;justify-content:center;margin-top:12px}
/* empty + error */
#ol-app .empty{margin-top:12px;padding:22px 18px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#ol-app .empty h3{margin:0;font-size:21px;font-weight:600}
#ol-app .empty p{margin:6px auto 14px;max-width:290px;color:var(--mu);font-size:14px;line-height:1.4}
#root #ol-app .cta{height:46px;padding:0 20px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:15px}
#ol-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#ol-app .err b{display:block;font-size:18px;font-weight:800}
#ol-app .err p{margin:6px 0 16px;color:var(--mu);font-size:14px}
#root #ol-app .err button{height:46px;padding:0 24px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:800}
/* sheet */
#ol-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important}
#ol-app .layer.show{display:block}
#ol-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#ol-app .layer.open .scrim{opacity:1}
#ol-app .panel{position:absolute;left:0;right:0;bottom:0;height:90%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--bg);box-shadow:0 -10px 40px rgba(40,10,20,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);max-width:none!important}
#ol-app .layer.open .panel{transform:translateY(0)}
#ol-app .panel.drag{transition:none}
#ol-app .grab{display:grid;place-items:center;height:22px;flex:none;cursor:grab;touch-action:none}
#ol-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#ol-app .shd{display:flex;align-items:center;gap:10px;padding:2px 16px 0;flex:none;touch-action:none}
#ol-app .shd h3{flex:1;min-width:0;margin:0;font-size:24px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #ol-app .xb{width:40px;height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu)}
#ol-app .srch{display:flex;align-items:center;gap:8px;margin:12px 16px 0;padding:0 12px;height:46px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);flex:none}
#ol-app .srch .ic{color:var(--mu);width:18px;height:18px}
#root #ol-app .srch input{flex:1;min-width:0;height:44px;min-height:0;border:0;outline:0;background:transparent;color:var(--tx);font-size:16px;padding:0;-webkit-appearance:none;appearance:none}
#ol-app .srch input::-webkit-search-cancel-button,#ol-app .srch input::-webkit-search-decoration{-webkit-appearance:none;display:none}
#root #ol-app .sclr{width:30px;height:30px;border-radius:15px;flex:none;display:none;place-items:center;background:var(--sf2);color:var(--mu)}
#ol-app .sclr .ic{width:15px;height:15px}
#root #ol-app .srch.has .sclr{display:grid}
#ol-app .sres{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 16px max(24px,env(safe-area-inset-bottom))}
#ol-app .mh{display:flex;justify-content:space-between;gap:8px;margin:18px 4px 6px;font-size:12.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--ac);white-space:nowrap}
#ol-app .mh span{color:var(--mu);font-weight:700;letter-spacing:.03em}
#ol-app .mgrp{border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden}
#root #ol-app .mrow{display:flex;gap:12px;align-items:baseline;width:100%;padding:12px 14px;text-align:left;white-space:normal;border-top:1px solid var(--hair);border-radius:0}
#root #ol-app .mrow:first-child{border-top:0}
#ol-app .mrow .ld{flex:none;width:52px;font-size:12px;font-weight:750;color:var(--mu);text-transform:uppercase;letter-spacing:.04em;white-space:nowrap}
#ol-app .mrow .ld b{display:block;font-size:17px;color:var(--tx)}
#ol-app .mrow .lx{flex:1;min-width:0;font-size:16px;line-height:1.38;overflow-wrap:break-word}
#ol-app mark{background:var(--mark);color:inherit;border-radius:3px;padding:0 1px}
#ol-app .none{padding:40px 10px;text-align:center;color:var(--mu);font-size:15px}
#ol-app .capn{margin:14px 4px 0;font-size:12.5px;color:var(--mu);text-align:center}
/* toast + fx */
#root #ol-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:50px;border-radius:22px;background:#2a161c;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #ol-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#ol-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:6px}
#root #ol-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ffb3c6;font-weight:750}
#ol-app .toast.noact{padding-right:16px}
#ol-app .toast.noact button{display:none}
#root #ol-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#ol-app.compact .scroll{padding:10px 12px 12px;overflow:hidden}
#root #ol-app.compact :is(.banner,.strip,.sec,.years,.future,.card,.list,.more,.back,.sub){display:none}
#ol-app.compact h1{font-size:24px}
#ol-app.compact .eyebrow{font-size:11px}
#root #ol-app.compact .round{width:40px;height:40px}
#ol-app.compact .hd{padding:0}
#ol-app.compact .page{margin-top:10px;padding:12px 14px 8px}
#ol-app.compact .otd1{display:flex}
#ol-app.compact .ruled{min-height:65px}
#root #ol-app.compact textarea.in{height:64px;min-height:64px}
#root #ol-app.compact .line{min-height:64px}
#ol-app.compact .pf{margin-top:4px}
#ol-app .otd1{display:none;align-items:baseline;gap:8px;margin-top:8px;padding:9px 12px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14px;min-width:0}
#ol-app .otd1 b{flex:none;color:var(--ac);font-size:12px;font-weight:800;letter-spacing:.05em}
#ol-app .otd1 span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@keyframes ol-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes ol-flip{0%{opacity:0;transform:perspective(900px) rotateX(-14deg) translateY(-8px);transform-origin:50% 0}100%{opacity:1;transform:none;transform-origin:50% 0}}
@keyframes ol-ink{from{clip-path:inset(0 100% 0 0);opacity:.4}to{clip-path:inset(0 0 0 0);opacity:1}}
@keyframes ol-rib{from{transform:scaleY(0)}to{transform:none}}
@keyframes ol-grow{from{transform:scaleY(0)}to{transform:none}}
@keyframes ol-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){#ol-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Every line"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div>
<div class="shd"><h3 class="serif">Every line</h3><button class="xb" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<label class="srch">${ic(I.search)}<input type="search" inputmode="search" enterkeyhint="search" placeholder="Search your lines" aria-label="Search your lines" autocomplete="off"><button class="sclr" data-s="clear" aria-label="Clear search">${ic(I.x)}</button></label>
<div class="sres"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sres = app.querySelector('.sres')
  const sinput = app.querySelector('.srch input')
  const toastEl = app.querySelector('.toast')

  // Compact = the ~360x300 card. Never switch layouts while a field has focus: on Android the
  // keyboard shrinks the WebView, and a re-render there would drop focus and close the keyboard.
  const typing = () => !!(document.activeElement && app.contains(document.activeElement) && document.activeElement.matches?.('textarea,input'))
  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 440) }
  sizeCheck()
  let lastW = app.clientWidth, layoutDirty = false
  const relayout = () => {
    if (typing()) { layoutDirty = true; return }
    layoutDirty = false
    const was = app.classList.contains('compact'); sizeCheck()
    if (!loaded) return
    if (was !== app.classList.contains('compact') || Math.abs(app.clientWidth - lastW) > 2) { lastW = app.clientWidth; renderAll() }
  }
  try { const ro = new ResizeObserver(relayout); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}
  const onFocusOut = () => { setT(() => { if (layoutDirty) relayout() }, 60) }
  app.addEventListener('focusout', onFocusOut)

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:130px;height:12px;border-radius:6px"></div><div class="sk" style="width:200px;height:34px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:160px;height:12px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:46px;height:46px;border-radius:50%"></div></div>
<div style="display:flex;gap:6px;margin-top:14px;overflow:hidden">${'<div class="sk" style="flex:none;width:46px;height:62px;border-radius:16px"></div>'.repeat(8)}</div>
<div class="sk" style="height:196px;margin-top:12px;border-radius:24px"></div>
<div class="sk" style="width:160px;height:20px;margin-top:26px;border-radius:8px"></div>
${'<div class="sk" style="height:78px;margin-top:10px;border-radius:20px"></div>'.repeat(3)}`

  // ───────────────────────── one rAF loop (tweens + ink burst) ─────────────────────────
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
    const set = (v) => { el.textContent = nf.format(Math.round(v)) }
    if (reduced || to <= 1) { set(to); return }
    let t0 = 0
    const tk = { step(now) { if (!t0) t0 = now; const p = Math.min(1, (now - t0) / 750); set(to * (1 - Math.pow(1 - p, 3))); return p < 1 }, end() { set(to) } }
    set(0); fx.add(tk); kick()
    // headless / backgrounded frames may never fire: land on the true value regardless
    setT(() => { if (fx.has(tk)) { fx.delete(tk); set(to) } }, 1100)
  }
  let fxCanvas = null
  function inkBurst(x, y, big) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = H * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = [PAL.ac, PAL.ac, PAL.gold, mix(PAL.ac, '#ffffff', 0.35)]
    const n = big ? 64 : 26
    const ps = Array.from({ length: n }, () => {
      const a = Math.random() * Math.PI * 2, v = (big ? 2.5 : 1.6) + Math.random() * (big ? 6.5 : 3.6)
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (big ? 2.2 : 1.2), r: 1.8 + Math.random() * (big ? 4.2 : 3), c: pal[(Math.random() * pal.length) | 0], life: 1, sq: Math.random() < 0.3 }
    })
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(2.5, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          p.vy += 0.15 * dt; p.vx *= 0.982; p.x += p.vx * dt; p.y += p.vy * dt; p.life -= (big ? 0.011 : 0.018) * dt
          if (p.life <= 0 || p.y > H + 20) continue
          alive++
          g.globalAlpha = Math.min(1, p.life * 1.5); g.fillStyle = p.c
          g.beginPath()
          if (p.sq) { const sp = Math.hypot(p.vx, p.vy); g.ellipse(p.x, p.y, p.r * (1 + sp * 0.12), p.r * 0.7, Math.atan2(p.vy, p.vx), 0, Math.PI * 2) } else g.arc(p.x, p.y, p.r, 0, Math.PI * 2)
          g.fill()
        }
        g.globalAlpha = 1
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
  toastEl.querySelector('button').addEventListener('click', () => { const f = undoFn; undoFn = null; toastEl.classList.remove('on'); if (f) f() })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── data ─────────────────────────
  const lines = new Map()
  let loaded = false
  let today = todayKey()
  let sel = today
  let editing = false
  let inkKey = ''
  let flip = false
  let statsAnim = true
  const drafts = new Map()
  {
    const dr = ctx.state?.draft
    if (dr && validKey(dr.d) && typeof dr.t === 'string' && dr.t) drafts.set(dr.d, clean(dr.t))
  }
  let draftT = 0
  const saveDraftState = (d, t) => {
    clearTimeout(draftT)
    // The host journals immediately; a widget-side debounce loses the final input.
    ctx.setState({ draft: t ? { ...(ctx.state?.draft?.d === d ? ctx.state.draft : {}), schemaVersion: 1, d, t } : null })
  }
  cleanups.push(() => clearTimeout(draftT))

  function sanitize(v) {
    if (!v || typeof v !== 'object' || !validKey(v.d)) return null
    const t = clean(v.t).trim()
    if (!t) return null
    return { d: v.d, t, at: Number(v.at) || 0, ...(v.sample ? { sample: true } : {}) }
  }
  async function put(e) {
    try { await ctx.store.put('l:' + e.d, e); return true } catch { toast('Couldn’t save — check your connection'); return false }
  }
  async function del(d) {
    try { await ctx.store.delete('l:' + d) } catch { toast('Couldn’t delete — try again') }
  }

  // Example pages: this date in the last three years plus a believable last fortnight.
  const BANK_OTD = [
    'Rain all morning, so I finally fixed the wobbly bookshelf. Small win.',
    'First cold run of the season. Lungs burned, mind went quiet.',
    'Mom called just to read me a recipe she found. Made it for dinner.',
    'Picked apples with Sam. We ate more than we kept.',
    'Long day at work, but the walk home under orange trees made up for it.',
    'Started the new book everyone keeps recommending. Already hooked.'
  ]
  const BANK = [
    'Coffee on the balcony before anyone was awake. Best ten minutes of the week.',
    'Finished the presentation. Nobody fell asleep, which I count as a triumph.',
    'Tried the ramen place on 5th. Worth the line.',
    'Cleaned out the hall closet and found the scarf I thought I’d lost.',
    'Video call with Lea — she’s moving to Lisbon in spring.',
    'Bad sleep, slow morning, surprisingly good afternoon.',
    'Bought tulip bulbs. Future me will be grateful in April.',
    'Walked the long way home and saw the first frost on the park benches.',
    'Said no to a meeting and spent the hour actually thinking.',
    'Made soup from whatever was in the fridge. It worked.',
    'Laughed so hard at dinner I had to leave the table.',
    'Quiet Sunday: laundry, a nap, one perfect pear.',
    'Ran into my old teacher at the market. She remembered my essay.',
    'Fixed the bike chain myself with a video and a lot of patience.',
    'Sunset turned the whole kitchen pink for about four minutes.',
    'Wrote three pages of the story I keep putting off.',
    'Rainy bus ride, good podcast, warm hands around a tea.',
    'Movie night with the neighbors. Their dog stole the popcorn.'
  ]
  function examples() {
    const out = []
    const T = parseKey(today)
    let seed = 11
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280 }
    let bi = 0
    const pick = () => BANK[(bi++) % BANK.length]
    const at = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 21, Math.floor(rnd() * 50)).getTime()
    // this calendar date, 1–3 years back
    for (let y = 1; y <= 3; y++) {
      const d = new Date(T.getFullYear() - y, T.getMonth(), T.getDate())
      if (d.getMonth() !== T.getMonth()) continue
      out.push({ d: keyOf(d), t: BANK_OTD[(y - 1) * 2], at: at(d), sample: true })
      // neighbours, so moving through the strip keeps "on this day" alive
      for (const off of [-1, -2, -4]) { if (rnd() < 0.62) { const dd = addDays(d, off); out.push({ d: keyOf(dd), t: pick(), at: at(dd), sample: true }) } }
    }
    // the last fortnight (today left empty, to be written)
    for (let i = 1; i <= 13; i++) {
      if (i === 5 || i === 9) continue
      const d = addDays(T, -i)
      out.push({ d: keyOf(d), t: pick(), at: at(d), sample: true })
    }
    return out
  }
  const hasSamples = () => { for (const e of lines.values()) if (e.sample) return true; return false }
  async function seedExamples() {
    for (const e of examples()) { if (!lines.has(e.d)) { lines.set(e.d, e); put(e) } }
  }

  async function load() {
    loaded = false
    try {
      const rows = await ctx.store.list()
      lines.clear()
      let seeded = false
      for (const r of rows || []) {
        const k = String(r?.key || '')
        if (k === 'meta') { seeded = !!r.value?.seeded; continue }
        if (k.startsWith('l:')) { const e = sanitize(r.value); if (e) lines.set(e.d, e) }
      }
      if (!seeded) {
        if (!lines.size) await seedExamples()
        ctx.store.put('meta', { seeded: true }).catch(() => {})
      }
      loaded = true
      statsAnim = true
      renderAll()
    } catch (e) {
      scroller.innerHTML = `<div class="err" role="alert"><b>Couldn’t open your journal</b><p>${esc(e?.message || 'Storage is not reachable right now.')}</p><button data-act="retry">Retry</button></div>`
    }
  }

  // ───────────────────────── derived ─────────────────────────
  const sortedDesc = () => [...lines.values()].sort((a, b) => (a.d < b.d ? 1 : -1))
  function streakAt(k) {
    let n = 0, d = k
    if (!lines.has(d)) d = shiftKey(d, -1)
    while (lines.has(d)) { n++; d = shiftKey(d, -1) }
    return n
  }
  function bestStreak() {
    const ks = [...lines.keys()].sort()
    let best = 0, run = 0, prev = ''
    for (const k of ks) { run = prev && shiftKey(prev, 1) === k ? run + 1 : 1; best = Math.max(best, run); prev = k }
    return best
  }
  function otdYears(k) {
    const sd = parseKey(k)
    const m = sd.getMonth(), dd = sd.getDate()
    let minY = sd.getFullYear()
    for (const e of lines.values()) { const y = Number(e.d.slice(0, 4)); if (y < minY) minY = y }
    const maxY = Math.max(parseKey(today).getFullYear(), sd.getFullYear())
    const out = []
    for (let y = maxY; y >= minY; y--) {
      if (y === sd.getFullYear()) continue
      if (m === 1 && dd === 29 && !isLeap(y)) continue
      const kk = `${y}-${pad(m + 1)}-${pad(dd)}`
      if (kk > today) continue
      out.push({ y, k: kk, e: lines.get(kk) || null })
    }
    return out.slice(0, 10)
  }
  function relYears(fromY, y) {
    const n = fromY - y
    if (n > 0) return n === 1 ? '1 year ago' : `${n} years ago`
    return -n === 1 ? '1 year later' : `${-n} years later`
  }
  const MILESTONES = [3, 7, 14, 30, 50, 100, 200, 365, 500, 730, 1000]

  // ───────────────────────── render ─────────────────────────
  function pageHtml() {
    const sd = parseKey(sel)
    const e = lines.get(sel)
    const isToday = sel === today
    const ty = parseKey(today).getFullYear()
    const label = isToday ? 'Today’s line' : sel === shiftKey(today, -1) ? 'Yesterday' : sd.getFullYear() !== ty ? relYears(ty, sd.getFullYear()) : sel >= shiftKey(today, -6) ? fmtWdL.format(sd) : `${Math.round((parseKey(today) - sd) / 864e5)} days ago`
    const writing = editing || !e || drafts.has(sel)
    let h = `<div class="page${flip && !reduced ? ' flip' : ''}" data-k="${sel}"><div class="ribbon"></div>
<div class="ph"><span class="pl">${esc(label)}</span><span class="pd">${esc(fmtFull.format(sd))}</span></div>
<div class="ruled serif">`
    if (writing) {
      const val = drafts.has(sel) ? drafts.get(sel) : e ? e.t : ''
      const ph = isToday ? PROMPTS[dayOfYear(sd) % PROMPTS.length] : `What happened on ${fmtWdL.format(sd)}?`
      h += `<textarea class="in serif" rows="3" maxlength="${MAX}" enterkeyhint="done" autocapitalize="sentences" spellcheck="true" aria-label="Your line for ${esc(fmtFull.format(sd))}" placeholder="${esc(ph)}">${esc(val)}</textarea></div>
<div class="pf"><div class="meta"><svg class="cnt" viewBox="0 0 26 26" aria-hidden="true"><circle class="tr" cx="13" cy="13" r="10"/><circle class="fg" cx="13" cy="13" r="10" stroke-dasharray="62.83" stroke-dashoffset="62.83" transform="rotate(-90 13 13)"/></svg><span class="left"></span></div>
${e ? `<button class="chip del" data-act="delete" aria-label="Delete this line">${ic(I.trash)}</button><button class="chip sq" data-act="cancel" aria-label="Cancel editing">${ic(I.x)}</button>` : ''}
<button class="keep" data-act="keep">${ic(I.check)}Keep it</button></div>`
    } else {
      const t = new Date(e.at || sd.getTime())
      const sameDay = keyOf(t) === sel
      h += `<button class="line serif${inkKey === sel && !reduced ? ' ink' : ''}" data-act="edit" aria-label="Edit this line">${esc(e.t)}</button></div>
<div class="pf"><div class="meta">${e.sample ? '<span class="ex" style="margin:0">EXAMPLE</span>' : ''}${sameDay && e.at ? `Written at ${esc(fmtTime.format(t))}` : e.at ? `Added ${esc(fmtMDs.format(t))}` : ''}</div>
<button class="chip ac" data-act="edit">${ic(I.pen)}Edit</button></div>`
    }
    h += `</div>`
    inkKey = ''
    return h
  }
  const PROMPTS = [
    'One line about today…', 'What made today today?', 'The moment you’d keep…', 'What surprised you?',
    'Who did you think about?', 'Something small and good…', 'What did today taste like?', 'If today had a title…'
  ]

  function renderAll() {
    if (!loaded) return
    today = todayKey()
    if (sel > today) sel = today
    const top = scroller.scrollTop
    const compact = app.classList.contains('compact')
    const T = parseKey(today)
    const all = sortedDesc()
    const st = streakAt(today)
    const sd = parseKey(sel)
    let h = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtWdL.format(T))} · Day ${dayOfYear(T)}</div><h1 class="serif">${esc(fmtMD.format(T))}</h1>
<div class="sub">${st >= 2 ? `${ic(I.flame)}<b>${plural(st, 'day')}</b> in a row · ` : ''}${all.length ? plural(all.length, 'line') : 'Your first page is today'}</div></div>
<button class="round" data-act="all" aria-label="Every line">${ic(I.book)}</button></div>`
    if (hasSamples() && !compact) h += `<div class="banner"><span>Example lines, so you can look around.</span><button class="ghost" data-act="clear-ex">Clear examples</button></div>`
    // strip: the last 3 weeks, today at the right
    h += `<div class="strip" role="tablist" aria-label="Recent days">`
    for (let i = 20; i >= 0; i--) {
      const d = addDays(T, -i), k = keyOf(d)
      h += `<button class="day${lines.has(k) ? ' has' : ''}${k === sel ? ' on' : ''}${i === 0 ? ' tod' : ''}" data-day="${k}" role="tab" aria-selected="${k === sel}" aria-label="${esc(fmtFull.format(d))}${lines.has(k) ? ', written' : ''}"><small>${i === 0 ? 'Today' : esc(fmtWdS.format(d).slice(0, 3))}</small><b>${d.getDate()}</b><i></i></button>`
    }
    h += `</div>`
    if (sel < shiftKey(today, -20)) h += `<button class="back" data-act="today">${ic(I.back)}Back to today</button>`
    h += pageHtml()
    flip = false
    // on this day
    const yrs = otdYears(sel)
    const anyPrev = yrs.some((y) => y.e)
    if (compact) {
      const f = yrs.find((y) => y.e)
      if (f) h += `<div class="otd1"><b>${f.y}</b><span class="serif">${esc(f.e.t)}</span></div>`
    }
    h += `<div class="sec"><div class="tt"><h2 class="serif">On ${esc(fmtMD.format(sd))}</h2><small>${anyPrev ? `${plural(yrs.filter((y) => y.e).length, 'other year')} on this page` : 'Year after year, on one page'}</small></div>
${all.length > 3 ? `<button class="chip ac" data-act="shuffle">${ic(I.shuffle)}Surprise me</button>` : ''}</div>`
    if (yrs.length && anyPrev) {
      h += `<div class="years">`
      yrs.forEach((y, i) => {
        const d = parseKey(y.k)
        h += `<button class="yr${y.e ? '' : ' none'}" data-day="${y.k}" style="animation-delay:${Math.min(i, 6) * 55}ms"><span class="yn">${y.y}</span><span class="yb"><span class="yk"><span>${relYears(sd.getFullYear(), y.y)} · ${esc(fmtWdL.format(d))}</span>${y.e?.sample ? '<span class="ex">EXAMPLE</span>' : ''}</span><span class="yt">${y.e ? esc(y.e.t) : 'No line that day — tap to add one'}</span></span></button>`
      })
      h += `</div>`
    }
    const nextY = sd.getFullYear() + 1
    if (!anyPrev || sel === today) {
      h += `<div class="future">${ic(I.env)}<div>${sel === today ? `On <b>${esc(fmtMD.format(sd))}, ${nextY}</b>, today’s line will be waiting right here.` : `Every line you write comes back on its date next year.`}</div></div>`
    }
    if (!all.length && !compact) {
      h += `<div class="empty"><h3 class="serif">A line a day, for years</h3><p>Write one sentence each day. On the same date next year, it shows up right above today’s page.</p><button class="cta" data-act="example">Try with examples</button></div>`
    }
    // this year
    if (!compact && all.length) {
      const y = T.getFullYear()
      const inYear = all.filter((e) => e.d.startsWith(y + '-')).length
      const doy = dayOfYear(T)
      const best = bestStreak()
      h += `<div class="sec"><div class="tt"><h2 class="serif">${y} in lines</h2><small>${plural(inYear, 'day')} written of ${doy} so far</small></div></div>
<div class="card"><div class="tiles">
<div class="tile"><b data-n="${inYear}">${nf.format(inYear)}</b><span>This year</span></div>
<div class="tile"><b data-n="${st}">${nf.format(st)}</b><span>Day streak</span></div>
<div class="tile"><b data-n="${best}">${nf.format(best)}</b><span>Best streak</span></div></div>
<div class="months">`
      for (let m = 0; m < 12; m++) {
        const days = new Date(y, m + 1, 0).getDate()
        const elapsed = m < T.getMonth() ? days : m === T.getMonth() ? T.getDate() : 0
        let n = 0
        for (let dd = 1; dd <= days; dd++) if (lines.has(`${y}-${pad(m + 1)}-${pad(dd)}`)) n++
        const r = elapsed ? n / elapsed : 0
        h += `<div class="mo${m === T.getMonth() ? ' cur' : ''}${m > T.getMonth() ? ' fut' : ''}" title="${n}/${elapsed}"><div class="bar"><i style="height:${Math.round(r * 100)}%;animation-delay:${m * 35}ms${statsAnim ? '' : ';animation:none'}"></i></div><small>${esc(fmtMon1.format(new Date(y, m, 1)))}</small></div>`
      }
      h += `</div><div class="cap">Bars show the share of days with a line, month by month.</div></div>`
      // lately
      const recent = all.filter((e) => e.d !== sel).slice(0, 5)
      if (recent.length) {
        h += `<div class="sec"><div class="tt"><h2 class="serif">Lately</h2><small>Your most recent pages</small></div></div><div class="list">`
        for (const e of recent) {
          const d = parseKey(e.d)
          h += `<button class="lt" data-day="${e.d}"><span class="ld">${esc(fmtWdS.format(d))}<b>${esc(fmtMDs.format(d))}</b></span><span class="lx serif">${esc(e.t)}</span></button>`
        }
        h += `</div><div class="more"><button class="chip ac" data-act="all">${ic(I.book)}Every line</button></div>`
      }
    }
    scroller.innerHTML = h
    scroller.scrollTop = top
    // tween the tiles once per fresh load
    if (statsAnim) { scroller.querySelectorAll('.tile b[data-n]').forEach((b) => tweenNum(b, Number(b.dataset.n))); statsAnim = false }
    // centre the selected day in the strip
    const strip = scroller.querySelector('.strip')
    if (strip) {
      const on = strip.querySelector('.day.on')
      strip.scrollLeft = on ? on.offsetLeft - strip.clientWidth / 2 + on.offsetWidth / 2 : strip.scrollWidth
    }
    bindInput()
  }

  function bindInput() {
    const ta = scroller.querySelector('textarea.in')
    if (!ta) return
    const keep = scroller.querySelector('.keep')
    const left = scroller.querySelector('.left')
    const ring = scroller.querySelector('.cnt')
    const fg = ring.querySelector('.fg')
    const upd = () => {
      const v = clean(ta.value)
      if (v !== ta.value) { const p = ta.selectionStart; ta.value = v; try { ta.setSelectionRange(p, p) } catch {} }
      const n = v.length
      fg.setAttribute('stroke-dashoffset', String(62.83 * (1 - n / MAX)))
      ring.classList.toggle('warn', n > MAX - 20)
      left.textContent = n ? (lines.has(sel) ? String(MAX - n) : `${MAX - n} left`) : 'Up to 200 characters'
      keep.disabled = !v.trim()
      // grow by whole ruled lines so the text always sits on the rules
      ta.style.height = '0px'
      const base = app.classList.contains('compact') ? 64 : 96
      ta.style.height = Math.max(base, Math.ceil(ta.scrollHeight / 32) * 32) + 'px'
    }
    upd()
    ta.addEventListener('input', () => {
      upd()
      const v = clean(ta.value)
      const e = lines.get(sel)
      if (v && (!e || v !== e.t)) drafts.set(sel, v); else drafts.delete(sel)
      saveDraftState(sel, drafts.get(sel) || '')
    })
    ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); if (!keep.disabled) keepLine() } })
  }

  async function keepLine() {
    const ta = scroller.querySelector('textarea.in')
    if (!ta) return
    const t = clean(ta.value).trim()
    if (!t) return
    ta.blur()
    const was = lines.get(sel)
    const before = streakAt(today)
    const wasEmpty = !was
    const e = { d: sel, t, at: Date.now() }
    lines.set(sel, e)
    drafts.delete(sel); saveDraftState(sel, '')
    editing = false
    inkKey = sel
    renderAll()
    put(e)
    const st = streakAt(today)
    const milestone = st > before && MILESTONES.includes(st)
    const firstEver = [...lines.values()].filter((x) => !x.sample).length === 1 && wasEmpty
    if (milestone) toast(`${st}-day streak — keep the pages coming`)
    else if (firstEver) toast('Your first page. See you tomorrow.')
    else toast(wasEmpty ? (sel === today ? 'Kept. Next year it’s here on this page.' : `Added to ${fmtMDs.format(parseKey(sel))}`) : 'Line updated')
    if (wasEmpty) {
      const pg = scroller.querySelector('.page .ruled'), ar = app.getBoundingClientRect()
      const r = pg ? pg.getBoundingClientRect() : null
      setT(() => inkBurst(r ? r.left - ar.left + Math.min(r.width - 40, 60 + t.length * 2.2) : ar.width / 2, r ? r.top - ar.top + 20 : 220, milestone || firstEver), 520)
    }
  }

  function go(k, withFlip = true) {
    if (!validKey(k) || k > today) return
    if (k === sel) return
    sel = k; editing = false; flip = withFlip
    renderAll()
    const pg = scroller.querySelector('.page')
    if (pg) {
      const sr = scroller.getBoundingClientRect(), pr = pg.getBoundingClientRect()
      if (pr.top < sr.top || pr.top > sr.top + sr.height * 0.45) {
        const target = scroller.scrollTop + pr.top - sr.top - 70
        try { scroller.scrollTo({ top: Math.max(0, target), behavior: reduced ? 'auto' : 'smooth' }) } catch { scroller.scrollTop = Math.max(0, target) }
      }
    }
  }

  scroller.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b || !scroller.contains(b)) return
    if (b.dataset.day) { go(b.dataset.day, !b.classList.contains('day')); return }
    const a = b.dataset.act
    if (a === 'retry') { scroller.innerHTML = '<div class="sk" style="height:196px;margin-top:40px;border-radius:24px"></div>'; load(); return }
    if (a === 'keep') { keepLine(); return }
    if (a === 'edit') {
      editing = true; renderAll()
      const ta = scroller.querySelector('textarea.in')
      if (ta) { try { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length) } catch {} }
      return
    }
    if (a === 'cancel') { drafts.delete(sel); saveDraftState(sel, ''); editing = false; renderAll(); return }
    if (a === 'delete') {
      const old = lines.get(sel); if (!old) return
      lines.delete(sel); del(sel); drafts.delete(sel); saveDraftState(sel, ''); editing = false; renderAll()
      toast(`Deleted ${fmtMDs.format(parseKey(old.d))}`, () => { lines.set(old.d, old); put(old); renderAll() })
      return
    }
    if (a === 'today') { go(today); return }
    if (a === 'all') { openSheet(); return }
    if (a === 'shuffle') {
      const pool = [...lines.values()].filter((e) => e.d !== sel && e.d < shiftKey(today, -6))
      const src = pool.length ? pool : [...lines.values()].filter((e) => e.d !== sel)
      if (!src.length) return
      go(src[Math.floor(Math.random() * src.length)].d)
      return
    }
    if (a === 'example') {
      seedExamples(); statsAnim = true; renderAll()
      try { scroller.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }) } catch { scroller.scrollTop = 0 }
      return
    }
    if (a === 'clear-ex') {
      const ex = [...lines.values()].filter((e) => e.sample)
      for (const e of ex) { lines.delete(e.d); del(e.d) }
      statsAnim = true; renderAll()
      toast(`Cleared ${plural(ex.length, 'example')}`, () => { for (const e of ex) if (!lines.has(e.d)) { lines.set(e.d, e); put(e) } statsAnim = true; renderAll() })
      return
    }
  })

  // ───────────────────────── sheet: every line ─────────────────────────
  let closeT = 0, sheetOpen = false
  // matches start at a word ("rain" finds "rain" and "raining", not "train")
  const reEsc = (q) => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const wordRe = (q, flags) => { try { return new RegExp(`(^|[^\\p{L}\\p{N}])(${reEsc(q)})`, flags + 'iu') } catch { return null } }
  const matches = (text, q) => { const r = wordRe(q, ''); return r ? r.test(text) : text.toLowerCase().includes(q.toLowerCase()) }
  function hl(text, q) {
    if (!q) return esc(text)
    const r = wordRe(q, 'g')
    if (!r) return esc(text)
    let out = '', i = 0
    for (const m of text.matchAll(r)) { const st = m.index + m[1].length; out += esc(text.slice(i, st)) + `<mark>${esc(m[2])}</mark>`; i = st + m[2].length }
    return out + esc(text.slice(i))
  }
  function paintResults() {
    const q = sinput.value.trim()
    sinput.parentElement.classList.toggle('has', !!sinput.value)
    const all = sortedDesc().filter((e) => !q || matches(e.t, q))
    if (!lines.size) { sres.innerHTML = `<div class="none">No lines yet — today’s page is waiting.</div>`; return }
    if (!all.length) { sres.innerHTML = `<div class="none">Nothing matches “${esc(q)}”.</div>`; return }
    const CAP = 150
    const shown = all.slice(0, CAP)
    const groups = new Map()
    for (const e of shown) { const g = e.d.slice(0, 7); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(e) }
    let h = ''
    for (const [g, list] of groups) {
      const [y, m] = g.split('-').map(Number)
      h += `<div class="mh">${esc(fmtMY.format(new Date(y, m - 1, 1)))}<span>${plural(list.length, 'line')}</span></div><div class="mgrp">`
      for (const e of list) {
        const d = parseKey(e.d)
        h += `<button class="mrow" data-day="${e.d}"><span class="ld">${esc(fmtWdS.format(d))}<b>${d.getDate()}</b></span><span class="lx serif">${hl(e.t, q)}</span></button>`
      }
      h += `</div>`
    }
    h += `<div class="capn">${all.length > CAP ? `Showing the latest ${CAP} of ${nf.format(all.length)} — search to narrow it down.` : q ? `${plural(all.length, 'match')}` : `${plural(all.length, 'line')} in your journal`}</div>`
    sres.innerHTML = h
  }
  let searchT = 0
  sinput.addEventListener('input', () => { clearTimeout(searchT); searchT = setTimeout(paintResults, 120) })
  cleanups.push(() => clearTimeout(searchT))
  function openSheet() {
    sheetOpen = true
    sinput.value = ''
    paintResults()
    sres.scrollTop = 0
    clearTimeout(closeT)
    layer.classList.add('show')
    panel.style.transform = ''
    void panel.offsetHeight // commit the closed position, then slide in
    layer.classList.add('open')
  }
  function closeSheet() {
    sheetOpen = false
    layer.classList.remove('open')
    panel.style.transform = ''
    try { sinput.blur() } catch {}
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sres.innerHTML = '' }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  layer.addEventListener('click', (ev) => {
    if (ev.target.classList.contains('scrim')) { closeSheet(); return }
    const b = ev.target.closest('button'); if (!b) return
    if (b.dataset.s === 'close') { closeSheet(); return }
    if (b.dataset.s === 'clear') { ev.preventDefault(); sinput.value = ''; paintResults(); try { sinput.focus() } catch {} return }
    if (b.dataset.day) { const k = b.dataset.day; closeSheet(); setT(() => go(k), 120) }
  })
  // swipe down to dismiss — from the grab bar or the sheet header
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const start = (e) => {
      if (!e.target.closest('.grab,.shd') || e.target.closest('.xb')) return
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
  }

  // ───────────────────────── clock: midnight rollover ─────────────────────────
  let tick = 0
  function startTick() {
    clearInterval(tick)
    tick = setInterval(() => {
      if (ctx.paused) return
      const t = todayKey()
      if (t !== today) {
        const wasToday = sel === today
        today = t
        if (wasToday) sel = t
        const focused = document.activeElement && document.activeElement.matches?.('textarea.in')
        if (!focused && !sheetOpen) renderAll()
      }
    }, 60000)
  }
  startTick()
  cleanups.push(() => clearInterval(tick))
  const offPause = ctx.onPause?.(() => { clearInterval(tick); tick = 0; cancelAnimationFrame(raf); raf = 0 })
  const offResume = ctx.onResume?.(() => {
    startTick()
    if (loaded && todayKey() !== today) {
      const wasToday = sel === today
      today = todayKey(); if (wasToday) sel = today
      if (!sheetOpen) renderAll()
    }
    kick()
  })
  const offTheme = ctx.onThemeChange?.(() => {
    applyVars()
    if (!loaded) return
    const focused = document.activeElement && document.activeElement.matches?.('textarea.in')
    if (!focused) renderAll()
  })
  cleanups.push(() => app.removeEventListener('focusout', onFocusOut))
  cleanups.push(() => { try { offPause?.() } catch {} try { offResume?.() } catch {} try { offTheme?.() } catch {} })

  // ───────────────────────── go ─────────────────────────
  await load()
}
