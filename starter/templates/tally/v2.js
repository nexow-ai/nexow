// nexow:mobile-ready
// Tally — several named counters with history. The focused counter sits in a graphite
// "clicker" with rolling odometer drums and a big press-to-count button; every other counter
// is a row with today's tally marks and its own quick + button. Under it, the focused
// counter's history: today / 7 days / daily average / best day, 14 day bars, an 18 week heat
// map and a log of recent taps (bursts of quick taps are folded into one line).
//
// STORAGE (ctx.store — one key per counter and per (counter, month): two devices counting
// different things never clobber each other, and a year of daily use stays ~12 keys a counter)
//   tc:<id>         -> { id, name, color (palette key), step, goal (per day, 0 = none),
//                        created (ms), order, sample? }
//   tl:<id>:<YYYY-MM> -> { c:<id>, m:'YYYY-MM', ev:[[ms, delta] | [ms, value, 's', prev]] }
//                      one month of taps (the day comes from the local timestamp); 's' = the
//                      total was set (reset = set to 0). Past the size budget, older days fold
//                      into one net entry per run, so the key stays well under 64 KB.
//   ta:<id>         -> { c:<id>, days:{ 'YYYY-MM-DD': net } }  compact daily archive (the
//                      first-run examples ship their history this way: 1 key, not 60)
//   meta            -> { seeded: true }   examples are only ever added once
// The total is replayed from the archive + month logs in time order (cached per change). Writes are batched
// (400 ms per key) and flushed on pause / cleanup. ctx.state keeps UI prefs only:
// focus (counter id) and party ({ id: day } so the goal confetti fires once per day).
// Dates are LOCAL days built with getFullYear/getMonth/getDate (DST safe). No network.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('tly')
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
  // Counter colours: `l` = ink on light surfaces, `d` = bright tone (dark surfaces and the
  // graphite clicker, in both themes).
  const COLS = [
    { k: 'lime', n: 'Lime', l: '#4f8a0b', d: '#c5f03c' },
    { k: 'sky', n: 'Sky', l: '#1b7fd1', d: '#62b8ff' },
    { k: 'coral', n: 'Coral', l: '#e0483f', d: '#ff8a7a' },
    { k: 'amber', n: 'Amber', l: '#c27803', d: '#ffc24d' },
    { k: 'iris', n: 'Iris', l: '#5b55e0', d: '#a29dff' },
    { k: 'pink', n: 'Pink', l: '#d23b93', d: '#ff7cc8' },
    { k: 'teal', n: 'Teal', l: '#0b8f84', d: '#3ee0c8' },
    { k: 'slate', n: 'Slate', l: '#566173', d: '#b4bfd2' }
  ]
  const COL = Object.fromEntries(COLS.map((c) => [c.k, c]))
  let dark = false
  const ink = (k) => { const c = COL[k] || COL.lime; return dark ? c.d : c.l }
  const bright = (k) => (COL[k] || COL.lime).d
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#1c2410', 0.25) : mix(bg0, '#e9eedb', 0.75)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', '#5b6b2a', 0.07),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.46),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#2b3311', 0.1),
      '--ac': dark ? '#c5f03c' : '#4a7d06',
      '--lime': '#c5f03c',
      '--lime-ink': '#1a2400',
      '--dev1': dark ? '#1d2024' : '#2a2e33',
      '--dev2': dark ? '#121417' : '#16181b',
      '--devb': dark ? '1px solid rgba(255,255,255,.08)' : '1px solid rgba(0,0,0,.2)',
      '--del': dark ? '#f87171' : '#d42c2c',
      '--shadow': dark ? '0 0 #0000' : '0 1px 2px rgba(30,40,10,.05), 0 8px 22px rgba(30,40,10,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(18,22,8,.32)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const nf1 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1 })
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y || 2000, (m || 1) - 1, d || 1) }
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || '')) && !isNaN(parseKey(k))
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayD = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()) }
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const fmtMon = new Intl.DateTimeFormat(LOC, { month: 'short' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + nf.format(Math.abs(n))
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4.5v4h4"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    chevL: '<path d="M15 6l-6 6 6 6"/>',
    chevR: '<path d="M9 6l6 6-6 6"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>'
  }
  // Tally marks: groups of four strokes and a slash.
  function tallySvg(n, color, max = 20) {
    const shown = Math.min(n, max)
    const groups = Math.ceil(shown / 5)
    if (!shown) return ''
    let x = 1, s = ''
    for (let g = 0; g < groups; g++) {
      const k = Math.min(5, shown - g * 5)
      for (let i = 0; i < Math.min(4, k); i++) s += `<path d="M${x + i * 4.2} 2.5v11"/>`
      if (k === 5) s += `<path d="M${x - 1.6} 11.5L${x + 14.2} 4.5"/>`
      x += 21
    }
    const w = groups * 21
    return `<svg class="marks" viewBox="0 0 ${w} 16" width="${w}" height="16" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" aria-hidden="true">${s}</svg>${n > max ? `<span class="more">+${nf.format(n - max)}</span>` : ''}`
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'tl-app'
  app.innerHTML = `
<style>
#root.tly{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.tly>#tl-app{overflow:hidden!important;min-height:0;max-width:none!important}
#tl-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;overflow:hidden;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#tl-app *{box-sizing:border-box}
#root #tl-app *{max-width:none!important}
#root #tl-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
#root #tl-app svg{max-height:none!important}
#root #tl-app :is(h1,h2,p,label,b,span,div){overflow-wrap:normal}
#tl-app .ic{width:20px;height:20px;flex:none}
#tl-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#tl-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#tl-app .hd .t{flex:1;min-width:0}
#tl-app .eyebrow{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.025em;white-space:nowrap}
#tl-app h1 i{font-style:normal;color:var(--ac)}
#tl-app .sub{margin-top:5px;color:var(--mu);font-size:14px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #tl-app .new{width:48px;height:48px;border-radius:24px;flex:none;display:grid;place-items:center;background:var(--lime);color:var(--lime-ink);box-shadow:0 6px 16px rgba(120,160,10,.35);margin-bottom:2px}
#tl-app .new .ic{width:24px;height:24px;stroke-width:2.8}
#root #tl-app :is(.new,.pm,.side,.row,.rb,.cta,.preset,.pill,.sw,.seg button,.st button,.save,.del,.cyc,.mini):active{transform:scale(.95)}
/* example banner */
#tl-app .note{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--sf2);font-size:13.5px;line-height:1.3;color:var(--mu);animation:tl-in .4s both}
#tl-app .note b{color:var(--tx);font-weight:700}
#tl-app .note div{flex:1;min-width:0}
#root #tl-app .pill{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-size:13.5px;font-weight:750;border:var(--border);box-shadow:var(--shadow);flex:none}
/* clicker */
#tl-app .dev{position:relative;margin-top:14px;padding:16px 16px 16px;border-radius:28px;color:#fff;background:linear-gradient(165deg,var(--dev1),var(--dev2));border:var(--devb);
  box-shadow:0 18px 40px rgba(20,24,10,.22),inset 0 1px 0 rgba(255,255,255,.07);animation:tl-in .45s both;overflow:hidden}
#tl-app .dev::before{content:"";position:absolute;inset:0;background:radial-gradient(120% 70% at 85% -10%,color-mix(in srgb,var(--cc) 26%,transparent),transparent 60%);pointer-events:none}
#tl-app .dev>*{position:relative}
#tl-app .dtop{display:flex;align-items:center;gap:10px;min-height:36px}
#tl-app .dot{width:12px;height:12px;border-radius:6px;background:var(--cc);box-shadow:0 0 12px var(--cc);flex:none}
#tl-app .dname{flex:1;min-width:0;font-size:18px;font-weight:750;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .tag{font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;padding:3px 7px;border-radius:7px;background:rgba(255,255,255,.12);color:rgba(255,255,255,.75);flex:none}
#root #tl-app .mini{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;background:rgba(255,255,255,.09);color:rgba(255,255,255,.85);flex:none}
#tl-app .mini .ic{width:17px;height:17px}
#root #tl-app .cyc{display:none;width:36px;height:36px;border-radius:18px;place-items:center;background:rgba(255,255,255,.09);color:#fff;flex:none}
#tl-app .odo{display:flex;justify-content:center;gap:var(--dg);margin:16px 0 4px;padding:9px;border-radius:20px;background:#08090a;box-shadow:inset 0 2px 10px rgba(0,0,0,.7),0 1px 0 rgba(255,255,255,.06)}
#tl-app .dr{position:relative;width:var(--dw);height:var(--dh);border-radius:11px;overflow:hidden;flex:none;
  background:linear-gradient(180deg,#0e0f11 0%,#2b2e34 46%,#2b2e34 54%,#0e0f11 100%)}
#tl-app .dr::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.55),transparent 30%,transparent 70%,rgba(0,0,0,.55));pointer-events:none}
#tl-app .dr::before{content:"";position:absolute;left:0;right:0;top:50%;height:1px;background:rgba(0,0,0,.45);z-index:1}
#tl-app .reel{position:absolute;left:0;right:0;top:0;transition:transform .5s cubic-bezier(.2,.9,.25,1.12)}
#tl-app .reel span{display:block;height:var(--dh);line-height:var(--dh);text-align:center;font-size:calc(var(--dh) * .7);font-weight:700;letter-spacing:-.02em;color:#f4f6ee}
#tl-app .dr.lead .reel span{color:rgba(255,255,255,.16)}
#tl-app .dmeta{display:flex;align-items:center;gap:10px;margin-top:10px;min-height:22px;font-size:13.5px;font-weight:650;color:rgba(255,255,255,.7)}
#tl-app .dmeta .td{color:var(--cc);font-weight:800}
#tl-app .dmeta .ago{margin-left:auto;white-space:nowrap}
#tl-app .pips{display:flex;gap:4px;margin-top:10px;height:6px}
#tl-app .pips i{flex:1;border-radius:3px;background:rgba(255,255,255,.12);transition:background .3s}
#tl-app .pips i.on{background:var(--cc);box-shadow:0 0 8px color-mix(in srgb,var(--cc) 60%,transparent)}
#tl-app .pips.bar i{background:linear-gradient(90deg,var(--cc) var(--p),rgba(255,255,255,.12) var(--p))}
#tl-app .goalok{color:var(--cc)}
#tl-app .ctl{display:flex;align-items:center;gap:12px;margin-top:16px}
#root #tl-app .side{width:58px;height:58px;border-radius:29px;display:grid;place-items:center;background:rgba(255,255,255,.1);color:#fff;flex:none;transition:transform .12s}
#tl-app .side .ic{width:24px;height:24px}
#root #tl-app .pm{position:relative;flex:1;height:78px;border-radius:39px;background:var(--cc);color:#111408;font-size:30px;font-weight:850;letter-spacing:-.02em;display:flex;align-items:center;justify-content:center;gap:4px;
  box-shadow:0 10px 26px color-mix(in srgb,var(--cc) 40%,transparent),inset 0 -4px 0 rgba(0,0,0,.18),inset 0 2px 0 rgba(255,255,255,.35);transition:transform .1s}
#root #tl-app .pm:active{transform:scale(.96) translateY(2px);box-shadow:0 4px 12px color-mix(in srgb,var(--cc) 35%,transparent),inset 0 -1px 0 rgba(0,0,0,.18)}
#tl-app .pm .ic{width:28px;height:28px;stroke-width:3}
#tl-app .float{position:absolute;left:50%;top:6px;transform:translateX(-50%);font-size:22px;font-weight:850;color:var(--cc);pointer-events:none;animation:tl-up .8s ease-out forwards;text-shadow:0 2px 8px rgba(0,0,0,.4);z-index:3}
#tl-app .shake{animation:tl-shake .35s}
/* rows */
#tl-app .sec{display:flex;align-items:center;gap:8px;margin:24px 2px 10px;font-size:13px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#tl-app .sec .cnt{margin-left:auto;text-transform:none;letter-spacing:0;font-weight:600}
#tl-app .rows{display:flex;flex-direction:column;gap:8px}
#tl-app .row{display:flex;align-items:center;gap:12px;min-height:74px;padding:10px 10px 10px 14px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);cursor:pointer;animation:tl-in .4s both;transition:transform .12s;position:relative;overflow:hidden}
#tl-app .row::before{content:"";position:absolute;left:0;top:14px;bottom:14px;width:4px;border-radius:0 3px 3px 0;background:var(--rc)}
#tl-app .row.on{box-shadow:0 0 0 2px var(--rc),var(--shadow)}
#tl-app .row .rt{flex:1;min-width:0}
#tl-app .row .rn{display:flex;align-items:center;gap:6px;font-size:16px;font-weight:700;white-space:nowrap;overflow:hidden}
#tl-app .row .rn span{overflow:hidden;text-overflow:ellipsis}
#tl-app .row .rs em{font-style:normal;font-size:9.5px;line-height:14px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);background:var(--sf2);padding:1px 6px;border-radius:6px;flex:none}
#tl-app .row .rs{display:flex;align-items:center;gap:8px;margin-top:5px;height:16px;font-size:12.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden}
#tl-app .row .rs .marks{flex:none}
#tl-app .row .rs .more{font-weight:750;color:var(--rc)}
#tl-app .row .rv{font-size:26px;font-weight:800;letter-spacing:-.02em;white-space:nowrap;flex:none}
#root #tl-app .rb{width:48px;height:48px;border-radius:24px;display:grid;place-items:center;flex:none;background:color-mix(in srgb,var(--rc) 16%,var(--sf));color:var(--rc);transition:transform .1s}
#tl-app .rb .ic{width:22px;height:22px;stroke-width:2.8}
#tl-app .row.bump .rv{animation:tl-bump .3s}
@media (max-width:380px){#tl-app .row{gap:9px;padding-left:13px}#tl-app .row .rv{font-size:23px}#tl-app .row .rs{gap:6px}}
/* history */
#tl-app .stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
#tl-app .stat{padding:11px 10px 10px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0}
#tl-app .stat b{display:block;font-size:20px;font-weight:800;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .stat small{display:block;margin-top:1px;font-size:11.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .card{margin-top:10px;padding:14px 14px 12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#tl-app .ch{display:flex;align-items:baseline;gap:8px;font-size:13px;font-weight:700;color:var(--mu)}
#tl-app .ch b{color:var(--tx);font-size:15px}
#tl-app .ch span{margin-left:auto;font-weight:600;white-space:nowrap}
#tl-app .bars{display:flex;align-items:flex-end;gap:5px;height:118px;margin-top:12px;position:relative}
#tl-app .bars .gl{position:absolute;left:0;right:0;border-top:1.5px dashed color-mix(in srgb,var(--hc) 55%,transparent);pointer-events:none}
#tl-app .ch .gk{display:inline-block;width:12px;height:0;border-top:1.5px dashed var(--hc);vertical-align:middle;margin-right:5px}
#tl-app .bc{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;min-width:0}
#tl-app .bc i{display:block;width:100%;border-radius:6px 6px 3px 3px;background:color-mix(in srgb,var(--hc) 34%,var(--sf));min-height:3px;transform-origin:bottom;animation:tl-grow .5s both}
#tl-app .bc.t i{background:var(--hc)}
#tl-app .bc.z i{background:var(--sf2)}
#tl-app .bc em{font-style:normal;font-size:10px;font-weight:750;color:var(--hc);height:14px;line-height:14px;white-space:nowrap}
#tl-app .bl{display:flex;gap:5px;margin-top:6px}
#tl-app .bl span{flex:1;text-align:center;font-size:10.5px;font-weight:650;color:var(--mu)}
#tl-app .bl span.t{color:var(--tx);font-weight:800}
#tl-app .heat{display:grid;grid-template-rows:repeat(7,1fr);grid-auto-flow:column;grid-auto-columns:1fr;gap:3px;margin-top:12px}
#tl-app .heat i{display:block;aspect-ratio:1;border-radius:3.5px;background:var(--sf2)}
#tl-app .heat i.x{background:transparent}
#tl-app .heat i.t{box-shadow:0 0 0 1.5px var(--tx)}
#tl-app .hm{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:3px;margin-top:8px;height:13px}
#tl-app .hm span{font-size:10.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:visible}
#tl-app .leg{display:flex;align-items:center;justify-content:flex-end;gap:3px;margin-top:8px;font-size:11px;font-weight:600;color:var(--mu)}
#tl-app .leg i{width:11px;height:11px;border-radius:3px;display:block}
#tl-app .leg span{margin:0 4px}
#tl-app .log{margin-top:4px}
#tl-app .lday{font-size:12px;font-weight:750;letter-spacing:.04em;text-transform:uppercase;color:var(--mu);margin:12px 2px 4px}
#tl-app .lr{display:flex;align-items:center;gap:10px;min-height:38px;padding:0 2px;border-bottom:1px solid var(--hair);font-size:14.5px}
#tl-app .lr:last-child{border-bottom:0}
#tl-app .lr .lt{width:74px;flex:none;color:var(--mu);font-weight:600;font-size:13.5px}
#tl-app .lr .lx{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--mu);font-size:13.5px}
#tl-app .lr .lv{font-weight:800;white-space:nowrap;color:var(--hc)}
#tl-app .lr .lv.neg{color:var(--mu)}
#tl-app .lr .lv.set{color:var(--tx)}
#tl-app .faint{color:var(--mu);font-size:13.5px;padding:10px 2px 2px}
/* empty / error / skeleton */
#tl-app .empty{display:flex;flex-direction:column;align-items:center;text-align:center;padding:30px 10px 10px;animation:tl-in .45s both}
#tl-app .empty .art{width:132px;height:96px;border-radius:30px;display:grid;place-items:center;background:linear-gradient(165deg,var(--dev1),var(--dev2));box-shadow:0 14px 30px rgba(20,24,10,.2);margin-bottom:18px}
#tl-app .empty h2{margin:0;font-size:24px;font-weight:800;letter-spacing:-.02em}
#root #tl-app .empty p{margin:8px 0 18px;color:var(--mu);font-size:15px;max-width:290px!important;text-wrap:balance}
#root #tl-app .cta{height:52px;padding:0 26px;border-radius:26px;background:var(--lime);color:var(--lime-ink);font-weight:800;font-size:16px;display:inline-flex;align-items:center;gap:8px;box-shadow:0 8px 20px rgba(120,160,10,.32)}
#tl-app .presets{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:18px}
#root #tl-app .preset{height:40px;padding:0 14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14.5px;font-weight:650;display:inline-flex;align-items:center;gap:7px}
#tl-app .preset i{width:9px;height:9px;border-radius:5px;background:var(--pc)}
#root #tl-app .link{height:44px;margin-top:10px;padding:0 12px;color:var(--ac);font-weight:750;font-size:15px}
#tl-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#tl-app .err b{font-size:18px}
#tl-app .err p{color:var(--mu);margin:8px 0 18px}
#tl-app .sk{border-radius:14px;background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 45%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:tl-sh 1.3s linear infinite}
/* sheet */
#tl-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #tl-app .layer{max-height:none!important;overflow:hidden}
#tl-app .layer.show{display:block}
#tl-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#tl-app .layer.open .scrim{opacity:1}
#root #tl-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:92%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1)}
#root #tl-app .layer.open .panel{transform:translateY(0)}
#root #tl-app .panel.drag{transition:none}
#tl-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#tl-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#tl-app .sbody{overflow-y:auto;overscroll-behavior:contain;padding:2px 18px max(20px,env(safe-area-inset-bottom))}
#tl-app .sbody h3{margin:2px 0 12px;font-size:21px;font-weight:800;letter-spacing:-.015em}
#tl-app .lab{display:block;margin:16px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#root #tl-app .inp{display:block;width:100%;height:52px;padding:0 16px;border-radius:16px;border:1.5px solid var(--hair);background:var(--bg);color:var(--tx);font:inherit;font-size:17px;font-weight:600;outline:none;-webkit-user-select:text;user-select:text}
#root #tl-app .inp:focus{border-color:var(--ac)}
#tl-app .qp{display:flex;gap:8px;overflow-x:auto;margin:0 -18px;padding:2px 18px 4px;scrollbar-width:none}
#tl-app .qp::-webkit-scrollbar{display:none}
#root #tl-app .qp .preset{flex:none;box-shadow:none;background:var(--sf2);height:36px;font-size:14px}
#tl-app .sws{display:grid;grid-template-columns:repeat(8,1fr);gap:8px}
#root #tl-app .sw{aspect-ratio:1;width:100%;border-radius:50%;background:var(--pc);position:relative;transition:transform .12s}
#tl-app .sw.on::after{content:"";position:absolute;inset:-4px;border-radius:50%;border:2.5px solid var(--pc)}
#tl-app .seg{display:flex;gap:4px;padding:4px;border-radius:16px;background:var(--sf2)}
#root #tl-app .seg button{flex:1;height:42px;border-radius:12px;font-size:15.5px;font-weight:750;color:var(--mu)}
#root #tl-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(0,0,0,.12),inset 0 0 0 1px var(--hair)}
#tl-app .st{display:flex;align-items:center;gap:10px}
#root #tl-app .st button{width:48px;height:48px;border-radius:24px;background:var(--sf2);display:grid;place-items:center;flex:none}
#root #tl-app .st .inp{text-align:center;flex:1}
#tl-app .hint{margin:6px 2px 0;font-size:12.5px;color:var(--mu)}
#root #tl-app .save{display:block;width:100%;height:54px;margin-top:22px;border-radius:27px;background:var(--lime);color:var(--lime-ink);font-size:17px;font-weight:800}
#root #tl-app .save:disabled{opacity:.45}
#tl-app .acts{display:flex;gap:8px;margin-top:10px}
#root #tl-app .del{flex:1;height:48px;border-radius:24px;background:var(--sf2);color:var(--del);font-weight:750;font-size:15px;display:inline-flex;align-items:center;justify-content:center;gap:6px}
#root #tl-app .del.soft{color:var(--tx)}
#tl-app .del .ic{width:18px;height:18px}
/* toast + fx */
#root #tl-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;width:max-content;padding:8px 8px 8px 16px;border-radius:22px;background:#1b1e14;color:#f2f5e8;font-size:14.5px;font-weight:600;border:1px solid rgba(255,255,255,.1);box-shadow:0 10px 30px rgba(0,0,0,.3);transition:transform .25s,opacity .25s;white-space:nowrap}
#root #tl-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#tl-app .toast span{overflow:hidden;text-overflow:ellipsis}
#root #tl-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.12);color:#c5f03c;font-weight:800}
#tl-app .toast.noact button{display:none}
#root #tl-app .toast.noact{padding-right:16px}
#root #tl-app canvas.fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
/* compact card */
#tl-app.compact .scroll{padding:8px 10px}
#tl-app.compact :is(.hd,.note,.list,.hist,.sec){display:none}
#root #tl-app.compact .mini{display:none}
#tl-app.compact .dev{margin-top:0;padding:12px 12px 12px;border-radius:24px}
#tl-app.compact .odo{margin:10px 0 2px;padding:7px}
#tl-app.compact .dmeta{margin-top:6px}
#tl-app.compact .ctl{margin-top:10px}
#root #tl-app.compact .side{width:50px;height:50px}
#root #tl-app.compact .pm{height:60px;font-size:24px}
#root #tl-app.compact .cyc{display:grid}
#tl-app.compact .empty{padding:10px}
#tl-app.compact .empty .art,#tl-app.compact .presets,#tl-app.compact .empty .link{display:none}
@keyframes tl-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes tl-up{0%{opacity:0;transform:translate(-50%,8px) scale(.8)}20%{opacity:1}100%{opacity:0;transform:translate(-50%,-46px) scale(1.1)}}
@keyframes tl-shake{0%,100%{transform:none}25%{transform:translateX(-6px)}75%{transform:translateX(6px)}}
@keyframes tl-bump{40%{transform:scale(1.14)}}
@keyframes tl-grow{from{transform:scaleY(0)}to{transform:none}}
@keyframes tl-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){#tl-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Counter"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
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
  try {
    const ro = new ResizeObserver(() => { const was = app.classList.contains('compact'); sizeCheck(); if (loaded && was !== app.classList.contains('compact')) renderAll(false) })
    ro.observe(app); cleanups.push(() => ro.disconnect())
  } catch {}

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:150px;height:12px;border-radius:6px"></div><div class="sk" style="width:110px;height:34px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:170px;height:12px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:48px;height:48px;border-radius:50%"></div></div>
<div class="sk" style="height:282px;margin-top:14px;border-radius:28px"></div>
<div class="sk" style="height:74px;margin-top:40px;border-radius:22px"></div>
<div class="sk" style="height:74px;margin-top:8px;border-radius:22px"></div>`

  // ───────────────────────── one rAF loop (confetti only, idle otherwise) ─────────────────────────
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
  function confetti(x, y, big, colors) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = H * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = colors && colors.length ? colors : ['#c5f03c', '#62b8ff', '#ff8a7a', '#ffc24d', '#a29dff']
    const N = big ? 110 : 36
    const ps = Array.from({ length: N }, () => {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * (big ? 3.4 : 2)
      const v = (big ? 5 : 3.5) + Math.random() * (big ? 7 : 4)
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1.5, r: 3 + Math.random() * 3.5, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: pal[(Math.random() * pal.length) | 0], life: 1, bar: Math.random() < 0.55 }
    })
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(2.2, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vy += 0.24 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= 0.01 * dt
          if (p.y > H + 20) p.life = 0
          if (p.life <= 0) continue
          alive++
          g.save(); g.globalAlpha = Math.min(1, p.life * 1.6); g.translate(p.x, p.y); g.rotate(p.rot); g.fillStyle = p.c
          if (p.bar) g.fillRect(-p.r * 0.35, -p.r, p.r * 0.7, p.r * 2); else { g.beginPath(); g.arc(0, 0, p.r * 0.7, 0, 6.283); g.fill() }
          g.restore()
        }
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, H) }
    })
    kick()
  }

  // ───────────────────────── state ─────────────────────────
  const counters = new Map() // id -> counter
  const logs = new Map()     // `${id}:${month}` -> { c, m, ev }
  const arch = new Map()     // id -> { c, days }
  let today = keyOf(todayD())
  const st = ctx.state || {}
  let focusId = typeof st.focus === 'string' ? st.focus : null
  let party = st.party && typeof st.party === 'object' ? { ...st.party } : {}
  const saveState = (patch) => { try { ctx.setState?.(patch) } catch {} }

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

  // Send authored counter changes to the durable host immediately; only failed writes retry.
  const pending = new Map()
  let flushT = 0, failShown = 0
  function flush() {
    clearTimeout(flushT); flushT = 0
    const batch = [...pending]; pending.clear()
    for (const [k, v] of batch) {
      Promise.resolve().then(() => (v === null ? ctx.store.delete(k) : ctx.store.put(k, v))).catch(() => {
        if (!pending.has(k)) pending.set(k, v)
        if (Date.now() - failShown > 6000) { failShown = Date.now(); toast('Couldn’t save — will retry') }
        if (!flushT) flushT = setTimeout(flush, 4000)
      })
    }
  }
  const queue = (k, v) => { pending.set(k, v === null ? null : JSON.parse(JSON.stringify(v))); flush() }
  cleanups.push(() => flush())
  const putCounter = (c) => queue('tc:' + c.id, c)
  const putLog = (doc) => { ver++; queue(`tl:${doc.c}:${doc.m}`, doc) }

  function sanitizeCounter(v) {
    if (!v || typeof v !== 'object' || !v.id) return null
    const step = Math.round(Number(v.step))
    return {
      id: String(v.id), name: String(v.name || 'Counter').slice(0, 40), color: COL[v.color] ? v.color : 'lime',
      step: step >= 1 && step <= 1000 ? step : 1, goal: Math.max(0, Math.min(1e6, Math.round(Number(v.goal) || 0))),
      created: Number(v.created) || Date.now(), order: Number(v.order) || 0, sample: !!v.sample
    }
  }
  const cleanEv = (ev) => (Array.isArray(ev) ? ev : []).filter((e) => Array.isArray(e) && isFinite(e[0]) && isFinite(e[1])).slice(-3000)

  // ───────────────────────── math ─────────────────────────
  const noon = (k) => { const d = parseKey(k); return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime() }
  const logDocsOf = (id) => [...logs.values()].filter((d) => d.c === id)
  const monthOf = (k) => String(k).slice(0, 7)
  // Replay archive + month logs in time order: total, net per day, the last tap. Cached until
  // the next change (ver), so a render with many counters and years of taps stays cheap.
  let ver = 0
  const statCache = new Map()
  function stats(id) {
    const hit = statCache.get(id)
    if (hit && hit.ver === ver && hit.today === today) return hit.s
    const s = statsRaw(id)
    statCache.set(id, { ver, today, s })
    return s
  }
  function statsRaw(id) {
    const evs = []
    const a = arch.get(id)
    if (a) for (const k in a.days) if (validKey(k) && isFinite(a.days[k])) evs.push([noon(k), +a.days[k], 'a', k])
    for (const doc of logDocsOf(id)) for (const e of doc.ev) evs.push([e[0], e[1], e[2] === 's' ? 's' : '', keyOf(new Date(e[0])), e[3]])
    evs.sort((x, y) => x[0] - y[0])
    let total = 0, last = 0
    const by = new Map()
    for (const e of evs) {
      if (e[2] === 's') total = Math.max(0, e[1])
      else { total = Math.max(0, total + e[1]); by.set(e[3], (by.get(e[3]) || 0) + e[1]) }
      if (e[2] !== 'a') last = Math.max(last, e[0])
    }
    return { total, by, last, evs }
  }
  const todayDoc = (id, create) => {
    const m = monthOf(today), k = `${id}:${m}`
    let d = logs.get(k)
    if (!d && create) { d = { c: id, m, ev: [] }; logs.set(k, d) }
    return d
  }
  const ordered = () => [...counters.values()].sort((a, b) => a.order - b.order || a.created - b.created)
  const focused = () => {
    const list = ordered()
    return counters.get(focusId) || list[0] || null
  }

  // ───────────────────────── examples ─────────────────────────
  function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
  function samples() {
    const T = parseKey(today), now = Date.now()
    const dayStart = T.getTime()
    const specs = [
      { name: 'Push-ups', color: 'lime', step: 10, goal: 50, hist: (r) => (r() < 0.72 ? (2 + Math.floor(r() * 5)) * 10 : 0), todayTaps: 3 },
      { name: 'Glasses of water', color: 'sky', step: 1, goal: 8, hist: (r) => 4 + Math.floor(r() * 6), todayTaps: 5 },
      { name: 'Coffee', color: 'amber', step: 1, goal: 0, hist: (r) => 1 + Math.floor(r() * 3.4), todayTaps: 2 },
      { name: 'Pages read', color: 'iris', step: 10, goal: 30, hist: (r) => (r() < 0.8 ? Math.floor(r() * 6) * 10 : 0), todayTaps: 1 }
    ]
    const out = []
    specs.forEach((s, i) => {
      const r = rng(97 + i * 131)
      const id = 'ex-' + uid() + i
      const created = dayStart - 130 * 864e5
      const c = { id, name: s.name, color: s.color, step: s.step, goal: s.goal, created, order: i, sample: true }
      const hist = {}
      for (let n = 125; n >= 1; n--) { const v = s.hist(r); if (v) hist[keyOf(addDays(T, -n))] = v }
      // Today's taps land before "now", spread over the waking part of the day so far.
      const from = Math.max(dayStart + 6.5 * 36e5, now - 9 * 36e5), span = Math.max(0, now - 60e3 - from)
      const ev = []
      for (let k = 0; k < s.todayTaps; k++) {
        const t = span > 0 ? from + span * ((k + 0.4 + r() * 0.5) / s.todayTaps) : now - (s.todayTaps - k) * 60e3
        ev.push([Math.min(now - 30e3, Math.round(t)), s.step])
      }
      out.push({ c, a: { c: id, days: hist, sample: true }, d: { c: id, m: monthOf(today), ev, sample: true } })
    })
    return out
  }
  function addSamples() {
    for (const { c, a, d } of samples()) {
      counters.set(c.id, c); arch.set(c.id, a); logs.set(`${c.id}:${d.m}`, d)
      putCounter(c); queue('ta:' + c.id, a); putLog(d)
    }
    focusId = ordered()[0]?.id || null; saveState({ focus: focusId })
  }

  // ───────────────────────── load ─────────────────────────
  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    counters.clear(); logs.clear(); arch.clear(); ver++
    let seeded = false
    for (const r of rows || []) {
      const k = String(r?.key || ''), v = r?.value
      if (k === 'meta') { seeded = !!v?.seeded; continue }
      if (k.startsWith('tc:')) { const c = sanitizeCounter(v); if (c) counters.set(c.id, c) }
      else if (k.startsWith('tl:') && v && typeof v === 'object' && /^\d{4}-\d{2}$/.test(String(v.m)) && v.c) logs.set(`${v.c}:${v.m}`, { c: String(v.c), m: v.m, ev: cleanEv(v.ev), sample: !!v.sample })
      else if (k.startsWith('ta:') && v && typeof v === 'object' && v.c && v.days && typeof v.days === 'object') arch.set(String(v.c), { c: String(v.c), days: { ...v.days }, sample: !!v.sample })
    }
    if (!seeded) {
      if (!counters.size) addSamples()
      queue('meta', { seeded: true })
    }
    loaded = true
    renderAll(true)
    startTick()
  }
  function showError(e) {
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(todayD()))}</div><h1>Tally<i>.</i></h1></div></div>
<div class="err"><b>Couldn’t load your counters</b><p>${esc(e?.message || 'Something went wrong.')}</p><button class="cta" data-act="retry">Retry</button></div>`
  }

  // ───────────────────────── render ─────────────────────────
  function drumsHTML(total) {
    const s = String(Math.max(0, Math.round(total)))
    const n = Math.max(4, s.length)
    const digits = s.padStart(n, '0')
    const firstSig = n - s.length
    const reel = '<div class="reel">' + '0123456789'.split('').map((d) => `<span>${d}</span>`).join('') + '</div>'
    return digits.split('').map((d, i) => `<div class="dr${i < firstSig ? ' lead' : ''}" data-d="${d}">${reel}</div>`).join('')
  }
  function sizeDrums(odo) {
    if (!odo) return
    const n = odo.children.length
    const avail = Math.max(160, (odo.clientWidth || app.clientWidth - 64) - 18)
    const compact = app.classList.contains('compact')
    const gap = n > 6 ? 4 : 6
    const w = Math.min(compact ? 46 : 58, Math.floor((avail - gap * (n - 1)) / n))
    odo.style.setProperty('--dw', w + 'px')
    odo.style.setProperty('--dg', gap + 'px')
    odo.style.setProperty('--dh', Math.round(Math.min(compact ? 58 : 82, w * 1.42)) + 'px')
    setReels(odo)
  }
  function setReels(odo) {
    const h = parseFloat(odo.style.getPropertyValue('--dh')) || 80
    for (const dr of odo.children) dr.firstElementChild.style.transform = `translateY(${-Number(dr.dataset.d) * h}px)`
  }
  function updateDrums(odo, total) {
    const s = String(Math.max(0, Math.round(total)))
    const n = Math.max(4, s.length)
    if (odo.children.length !== n) { odo.innerHTML = drumsHTML(total); sizeDrums(odo); return }
    const digits = s.padStart(n, '0'), firstSig = n - s.length
    ;[...odo.children].forEach((dr, i) => { dr.dataset.d = digits[i]; dr.classList.toggle('lead', i < firstSig) })
    setReels(odo)
  }
  function agoText(t) {
    if (!t) return 'No taps yet'
    const s = (Date.now() - t) / 1000
    if (s < 45) return 'Just now'
    if (s < 3600) return `${Math.round(s / 60)} min ago`
    const d = new Date(t)
    if (keyOf(d) === today) return 'Last at ' + fmtTime.format(d)
    if (keyOf(d) === keyOf(addDays(parseKey(today), -1))) return 'Last yesterday'
    return 'Last ' + fmtMed.format(d)
  }
  function metaHTML(c, s) {
    const td = s.by.get(today) || 0
    const done = c.goal > 0 && td >= c.goal
    const goal = c.goal > 0 ? `<span>${done ? '<b class="goalok">Goal reached</b>' : `of ${nf.format(c.goal)}`}</span>` : ''
    return `<span class="td">${signed(td) || '0'} today</span>${goal}<span class="ago" data-ago>${esc(agoText(s.last))}</span>`
  }
  function pipsHTML(c, s) {
    if (!(c.goal > 0)) return ''
    const td = Math.max(0, s.by.get(today) || 0)
    const segs = c.goal / c.step
    if (Number.isInteger(segs) && segs <= 12) {
      const on = Math.min(segs, Math.floor(td / c.step))
      return `<div class="pips">${Array.from({ length: segs }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('')}</div>`
    }
    return `<div class="pips bar" style="--p:${Math.min(100, (td / c.goal) * 100).toFixed(1)}%"><i></i></div>`
  }
  function heroHTML(c, s) {
    const list = ordered(), idx = list.indexOf(c)
    return `<div class="dev" style="--cc:${bright(c.color)}" data-hero="${esc(c.id)}">
<div class="dtop"><button class="cyc" data-act="cyc" data-v="-1" aria-label="Previous counter">${ic(I.chevL)}</button><span class="dot"></span><span class="dname">${esc(c.name)}</span>${c.sample ? '<span class="tag">Example</span>' : ''}${list.length > 1 && !c.sample ? `<span class="tag cyc-n" style="display:none">${idx + 1}/${list.length}</span>` : ''}<button class="mini" data-act="edit" aria-label="Edit ${esc(c.name)}">${ic(I.edit)}</button><button class="cyc" data-act="cyc" data-v="1" aria-label="Next counter">${ic(I.chevR)}</button></div>
<div class="odo" aria-label="${nf.format(s.total)}">${drumsHTML(s.total)}</div>
<div class="dmeta">${metaHTML(c, s)}</div>
${pipsHTML(c, s)}
<div class="ctl"><button class="side" data-act="dec" aria-label="Minus ${c.step}">${ic(I.minus)}</button><button class="pm" data-act="inc" aria-label="Plus ${c.step}">${ic(I.plus)}${nf.format(c.step)}</button><button class="side" data-act="reset" aria-label="Reset to zero">${ic(I.reset)}</button></div>
</div>`
  }
  function rowInner(c, s) {
    const td = s.by.get(today) || 0
    const taps = Math.max(0, Math.round(td / c.step))
    const sub = td ? `${tallySvg(taps, ink(c.color))}<span>${signed(td)} today</span>` : `<span>${c.goal ? `Goal ${nf.format(c.goal)} a day` : 'Nothing yet today'}</span>`
    return `<div class="rt"><div class="rn"><span>${esc(c.name)}</span></div><div class="rs">${sub}${c.sample ? '<em>Example</em>' : ''}</div></div>
<div class="rv">${nf.format(s.total)}</div><button class="rb" data-act="rinc" data-id="${esc(c.id)}" aria-label="Plus ${c.step} ${esc(c.name)}">${ic(I.plus)}</button>`
  }
  function rowHTML(c, s, i, on) {
    return `<div class="row${on ? ' on' : ''}" data-focus="${esc(c.id)}" style="--rc:${ink(c.color)};animation-delay:${Math.min(i, 8) * 45}ms" role="button" tabindex="0">${rowInner(c, s)}</div>`
  }
  function histHTML(c, s) {
    const hc = ink(c.color)
    const T = parseKey(today)
    const td = s.by.get(today) || 0
    let wk = 0
    for (let n = 0; n < 7; n++) wk += s.by.get(keyOf(addDays(T, -n))) || 0
    // Daily average over the days since the first activity (max 30), best day ever.
    const keys = [...s.by.keys()].filter(validKey).sort()
    const first = keys[0] || today
    const spanDays = Math.min(30, Math.max(1, Math.round((T - parseKey(first)) / 864e5) + 1))
    let sum30 = 0
    for (let n = 0; n < spanDays; n++) sum30 += s.by.get(keyOf(addDays(T, -n))) || 0
    let best = 0, bestK = ''
    for (const [k, v] of s.by) if (v > best) { best = v; bestK = k }
    const statsH = `<div class="stats">
<div class="stat"><b style="color:${hc}">${signed(td) || '0'}</b><small>Today</small></div>
<div class="stat"><b>${nf.format(wk)}</b><small>7 days</small></div>
<div class="stat"><b>${nf1.format(sum30 / spanDays)}</b><small>Daily avg</small></div>
<div class="stat"><b>${nf.format(best)}</b><small data-fit="Best day">${bestK ? 'Best ' + esc((parseKey(bestK).getMonth() + 1) + '/' + parseKey(bestK).getDate()) : 'Best day'}</small></div></div>`
    // 14 day bars
    const vals = Array.from({ length: 14 }, (_, i) => { const k = keyOf(addDays(T, i - 13)); return { k, v: Math.max(0, s.by.get(k) || 0) } })
    const mx = Math.max(1, c.goal, ...vals.map((x) => x.v))
    const H = 104
    const gl = c.goal > 0 ? `<div class="gl" style="bottom:${(c.goal / mx) * H}px"></div>` : ''
    const bars = vals.map((x, i) => `<div class="bc${x.k === today ? ' t' : ''}${x.v ? '' : ' z'}"><em>${x.k === today || (x.v === Math.max(...vals.map((y) => y.v)) && x.v) ? nf.format(x.v) : ''}</em><i style="height:${Math.max(3, (x.v / mx) * H)}px;animation-delay:${i * 22}ms"></i></div>`).join('')
    const lbl = vals.map((x) => `<span class="${x.k === today ? 't' : ''}">${esc(fmtWd.format(parseKey(x.k)))}</span>`).join('')
    const sum14 = vals.reduce((a, x) => a + x.v, 0)
    // heat map: 18 weeks, columns = weeks starting Sunday
    const WEEKS = 18
    const start = addDays(T, -T.getDay() - (WEEKS - 1) * 7)
    const hv = []
    for (let n = 0; n < WEEKS * 7; n++) { const d = addDays(start, n); const k = keyOf(d); hv.push({ k, v: d > T ? -1 : Math.max(0, s.by.get(k) || 0), d }) }
    const pos = hv.filter((x) => x.v > 0).map((x) => x.v).sort((a, b) => a - b)
    const q = (p) => pos.length ? pos[Math.min(pos.length - 1, Math.floor(p * pos.length))] : 1
    const qs = [q(0.25), q(0.5), q(0.8)]
    const lvl = (v) => (v <= 0 ? 0 : v <= qs[0] ? 1 : v <= qs[1] ? 2 : v <= qs[2] ? 3 : 4)
    const shade = (l) => (l === 0 ? '' : `background:color-mix(in srgb,${hc} ${[0, 30, 52, 76, 100][l]}%,var(--sf2))`)
    const cells = hv.map((x) => x.v < 0 ? '<i class="x"></i>' : `<i class="${x.k === today ? 't' : ''}" style="${shade(lvl(x.v))}"></i>`).join('')
    let lastM = -1
    const months = Array.from({ length: WEEKS }, (_, w) => { const d = addDays(start, w * 7); const m = d.getMonth(); if (m === lastM || w > WEEKS - 2) { if (m !== lastM) lastM = m; return '<span></span>' } lastM = m; return `<span>${esc(fmtMon.format(d))}</span>` }).join('')
    const active = hv.filter((x) => x.v > 0).length
    const legend = `<div class="leg"><span>Less</span>${[0, 1, 2, 3, 4].map((l) => `<i style="${l ? shade(l) : 'background:var(--sf2)'}"></i>`).join('')}<span>More</span></div>`
    return `<div class="sec">History<span class="cnt">${esc(c.name)}</span></div>${statsH}
<div class="card"><div class="ch"><b>Last 14 days</b><span>${c.goal > 0 ? `<i class="gk"></i>Goal ${nf.format(c.goal)} · ` : ''}${nf.format(sum14)} total</span></div><div class="bars">${gl}${bars}</div><div class="bl">${lbl}</div></div>
<div class="card"><div class="ch"><b>${WEEKS} weeks</b><span>${plural(active, 'active day', 'active days')}</span></div><div class="hm">${months}</div><div class="heat">${cells}</div>${legend}</div>
<div class="card"><div class="ch"><b>Recent</b></div><div class="log">${logHTML(c, s)}</div></div>`
  }
  // Recent log: taps within 3 minutes of each other (same sign) fold into one line.
  function logHTML(c, s) {
    const evs = s.evs.filter((e) => e[2] !== 'a').reverse()
    const groups = []
    for (const e of evs) {
      const g = groups[groups.length - 1]
      if (g && e[2] !== 's' && g.kind !== 's' && Math.sign(e[1]) === Math.sign(g.v) && g.t0 - e[0] < 180e3 && g.day === e[3]) { g.v += e[1]; g.n++; g.t0 = e[0] }
      else groups.push({ t: e[0], t0: e[0], v: e[1], n: 1, kind: e[2], prev: e[4], day: e[3] })
      if (groups.length > 14) break
    }
    if (groups.length > 14) groups.length = 14
    if (!groups.length) {
      const a = arch.get(c.id)
      return `<div class="faint">${a && Object.keys(a.days).length ? 'Older days are kept as daily totals — new taps show up here.' : 'Taps show up here as you count.'}</div>`
    }
    let html = '', lastDay = ''
    const yd = keyOf(addDays(parseKey(today), -1))
    for (const g of groups) {
      if (g.day !== lastDay) { lastDay = g.day; html += `<div class="lday">${g.day === today ? 'Today' : g.day === yd ? 'Yesterday' : esc(fmtMed.format(parseKey(g.day)))}</div>` }
      const time = fmtTime.format(new Date(g.t))
      if (g.kind === 's') html += `<div class="lr"><span class="lt">${esc(time)}</span><span class="lx">${g.v === 0 ? 'Reset' : 'Total set'}${isFinite(g.prev) ? ` · was ${nf.format(g.prev)}` : ''}</span><span class="lv set">= ${nf.format(g.v)}</span></div>`
      else html += `<div class="lr"><span class="lt">${esc(time)}</span><span class="lx">${g.n > 1 ? `${g.n} taps` : ''}</span><span class="lv${g.v < 0 ? ' neg' : ''}">${signed(g.v)}</span></div>`
    }
    return html
  }
  function emptyHTML() {
    const ps = PRESETS.map((p, i) => `<button class="preset" data-preset="${i}" style="--pc:${ink(p.color)}"><i></i>${esc(p.name)}</button>`).join('')
    return `<div class="empty"><div class="art"><svg width="78" height="44" viewBox="0 0 78 44" fill="none" stroke="#c5f03c" stroke-width="5" stroke-linecap="round"><path d="M10 8v28M22 8v28M34 8v28M46 8v28"/><path d="M4 32L54 12"/><path d="M66 8v28"/></svg></div>
<h2>Count anything</h2><p>Reps, glasses of water, laps, coffees, pages — one tap at a time, with a history for each.</p>
<button class="cta" data-act="new">${ic(I.plus)}New counter</button>
<div class="presets">${ps}</div>
<button class="link" data-act="examples">Try an example</button></div>`
  }
  function headerHTML() {
    const list = ordered()
    let taps = 0
    const t0 = parseKey(today).getTime(), t1 = addDays(parseKey(today), 1).getTime()
    for (const c of list) { const d = todayDoc(c.id); if (d) taps += d.ev.filter((e) => e[2] !== 's' && e[1] > 0 && e[0] >= t0 && e[0] < t1).length }
    const sub = list.length ? `${plural(list.length, 'counter', 'counters')} · ${plural(taps, 'tap', 'taps')} today` : 'Nothing counted yet'
    return `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(parseKey(today)))}</div><h1>Tally<i>.</i></h1><div class="sub" data-sub>${esc(sub)}</div></div><button class="new" data-act="new" aria-label="New counter">${ic(I.plus)}</button></div>`
  }
  function renderAll(anim) {
    if (!loaded) return
    const list = ordered()
    const c = focused()
    if (c && c.id !== focusId) { focusId = c.id }
    if (!list.length) { scroller.innerHTML = headerHTML() + emptyHTML(); return }
    const s = stats(c.id)
    const anySample = list.some((x) => x.sample)
    const note = anySample ? `<div class="note"><div><b>These are examples.</b> Tap around, then clear them when you’re ready.</div><button class="pill" data-act="clear-ex">Clear</button></div>` : ''
    const rows = list.map((x, i) => rowHTML(x, x.id === c.id ? s : stats(x.id), i, x.id === c.id)).join('')
    scroller.innerHTML = `${headerHTML()}${note}${heroHTML(c, s)}
<div class="list"><div class="sec">Counters<span class="cnt">${list.length > 1 ? 'Tap one to focus' : ''}</span></div><div class="rows">${rows}</div></div>
<div class="hist" style="--hc:${ink(c.color)}">${histHTML(c, s)}</div>`
    if (!anim) scroller.querySelectorAll('.row,.dev,.note,.bc i').forEach((n) => { n.style.animation = 'none' })
    const odo = scroller.querySelector('.odo')
    // Size the drums with transitions off so they do not roll in from 0 on every render.
    odo.querySelectorAll('.reel').forEach((r) => { r.style.transition = 'none' })
    sizeDrums(odo)
    void odo.offsetWidth
    odo.querySelectorAll('.reel').forEach((r) => { r.style.transition = '' })
    if (app.classList.contains('compact') && list.length > 1) scroller.querySelector('.cyc-n')?.style.removeProperty('display')
    fitLabels()
  }
  // A label that would be cut with an ellipsis (narrow phones) falls back to its short form.
  function fitLabels() { scroller.querySelectorAll('[data-fit]').forEach((n) => { if (n.scrollWidth > n.clientWidth + 1) n.textContent = n.dataset.fit }) }
  // Light refresh after a tap: drums, meta, pips, the row, the header line; history debounced.
  let histT = 0
  function refresh(id) {
    const c = counters.get(id)
    if (!c) return
    const s = stats(id)
    const row = scroller.querySelector(`.row[data-focus="${CSS.escape(id)}"]`)
    if (row) { row.innerHTML = rowInner(c, s); row.classList.remove('bump'); void row.offsetWidth; row.classList.add('bump') }
    const hero = scroller.querySelector('.dev')
    if (hero && hero.dataset.hero === id) {
      updateDrums(hero.querySelector('.odo'), s.total)
      hero.querySelector('.odo').setAttribute('aria-label', nf.format(s.total))
      hero.querySelector('.dmeta').innerHTML = metaHTML(c, s)
      const p = hero.querySelector('.pips'), np = pipsHTML(c, s)
      if (p) { if (np) p.outerHTML = np; else p.remove() } else if (np) hero.querySelector('.dmeta').insertAdjacentHTML('afterend', np)
      clearTimeout(histT)
      histT = setTimeout(() => { const h = scroller.querySelector('.hist'); if (h && focusId === id) { h.innerHTML = histHTML(c, stats(id)); h.querySelectorAll('.bc i').forEach((n) => { n.style.animation = 'none' }); fitLabels() } }, 260)
    }
    const sub = scroller.querySelector('[data-sub]')
    if (sub) sub.outerHTML = headerHTML().match(/<div class="sub" data-sub>.*?<\/div>/)[0]
    return s
  }
  cleanups.push(() => clearTimeout(histT))

  // ───────────────────────── counting ─────────────────────────
  // Keep a month key well under 64 KB (~20 bytes a tap): past 2000 entries, runs of taps on
  // the same past day fold into one net entry (totals and per-day sums stay exact); only if
  // today alone is that busy do today's runs fold too.
  function foldRuns(ev, keepToday) {
    const out = []
    for (const e of ev) {
      const p = out[out.length - 1]
      const day = keyOf(new Date(e[0]))
      if (p && e[2] !== 's' && p[2] !== 's' && keyOf(new Date(p[0])) === day && !(keepToday && day === today)) out[out.length - 1] = [e[0], p[1] + e[1]]
      else out.push(e)
    }
    return out
  }
  function compact(doc) {
    if (doc.ev.length <= 2000) return
    doc.ev.sort((a, b) => a[0] - b[0])
    let ev = foldRuns(doc.ev, true)
    if (ev.length > 2000) ev = foldRuns(ev, false)
    doc.ev = ev.slice(-3000)
  }
  function buzz() { try { navigator.vibrate?.(8) } catch {} }
  function floatAt(btn, text) {
    if (reduced || !btn) return
    const f = document.createElement('span')
    f.className = 'float'; f.textContent = text
    btn.parentElement.appendChild(f)
    setTimeout(() => f.remove(), 820)
  }
  function count(id, sign, btn) {
    const c = counters.get(id)
    if (!c) return
    const before = stats(id)
    let delta = sign * c.step
    if (before.total + delta < 0) delta = -before.total
    if (!delta) { const h = scroller.querySelector('.dev'); if (h) { h.classList.remove('shake'); void h.offsetWidth; h.classList.add('shake') } return }
    const doc = todayDoc(id, true)
    const e = [Date.now(), delta]
    doc.ev.push(e); compact(doc); putLog(doc)
    buzz()
    const s = refresh(id)
    if (btn && btn.classList.contains('pm')) floatAt(btn, signed(delta))
    if (sign < 0) toast(`${signed(delta)} from ${c.name}`, () => { const i = doc.ev.indexOf(e); if (i >= 0) { doc.ev.splice(i, 1); putLog(doc); refresh(id) } })
    else celebrate(c, before, s, btn)
  }
  function celebrate(c, before, s, btn) {
    const r = (btn || scroller.querySelector('.pm'))?.getBoundingClientRect()
    const ar = app.getBoundingClientRect()
    const x = r ? r.left - ar.left + r.width / 2 : app.clientWidth / 2, y = r ? r.top - ar.top + 10 : app.clientHeight / 2
    const td = s.by.get(today) || 0, tdB = before.by.get(today) || 0
    if (c.goal > 0 && tdB < c.goal && td >= c.goal && party[c.id] !== today) {
      party = { ...party, [c.id]: today }
      for (const k in party) if (party[k] !== today) delete party[k]
      saveState({ party })
      confetti(x, y, true, [bright(c.color), '#ffffff', '#c5f03c', ink(c.color)])
      toast(`${c.name}: daily goal reached`)
      return
    }
    const m = s.total >= 1000 ? 1000 : 100
    if (Math.floor(s.total / m) > Math.floor(before.total / m)) { confetti(x, y, false, [bright(c.color), '#ffffff']); toast(`${c.name} hit ${nf.format(Math.floor(s.total / m) * m)}`) }
  }
  function setTotal(id, value, label) {
    const before = stats(id)
    if (before.total === value) return
    const doc = todayDoc(id, true)
    const e = [Date.now(), value, 's', before.total]
    doc.ev.push(e); compact(doc); putLog(doc)
    refresh(id)
    const c = counters.get(id)
    toast(label || `${c?.name} set to ${nf.format(value)}`, () => { const i = doc.ev.indexOf(e); if (i >= 0) { doc.ev.splice(i, 1); putLog(doc); refresh(id) } })
  }
  // Removing a counter takes its archive and every day log with it; undo writes them back.
  function removeCounters(ids) {
    const snap = []
    for (const id of ids) {
      const c = counters.get(id)
      if (!c) continue
      const ds = logDocsOf(id), a = arch.get(id)
      snap.push({ c, ds, a })
      counters.delete(id); arch.delete(id); statCache.delete(id); ver++
      queue('tc:' + id, null); if (a) queue('ta:' + id, null)
      for (const d of ds) { logs.delete(`${id}:${d.m}`); queue(`tl:${id}:${d.m}`, null) }
    }
    return () => {
      for (const { c, ds, a } of snap) {
        counters.set(c.id, c); putCounter(c)
        if (a) { arch.set(c.id, a); queue('ta:' + c.id, a); ver++ }
        for (const d of ds) { logs.set(`${c.id}:${d.m}`, d); putLog(d) }
      }
      renderAll(false)
    }
  }

  // ───────────────────────── presets ─────────────────────────
  const PRESETS = [
    { name: 'Glasses of water', color: 'sky', step: 1, goal: 8 },
    { name: 'Push-ups', color: 'lime', step: 10, goal: 50 },
    { name: 'Coffee', color: 'amber', step: 1, goal: 0 },
    { name: 'Pages read', color: 'iris', step: 10, goal: 30 },
    { name: 'Laps', color: 'teal', step: 1, goal: 20 },
    { name: 'Cigarettes', color: 'slate', step: 1, goal: 0 }
  ]
  function addCounter(base) {
    const list = ordered()
    const c = sanitizeCounter({ ...base, id: uid(), created: Date.now(), order: (list[list.length - 1]?.order ?? -1) + 1 })
    counters.set(c.id, c); putCounter(c)
    focusId = c.id; saveState({ focus: focusId })
    renderAll(true)
    scroller.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
    return c
  }

  // ───────────────────────── events ─────────────────────────
  scroller.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act],[data-focus],[data-preset]')
    if (!b) return
    const act = b.dataset.act
    if (act === 'inc' || act === 'dec') { const h = b.closest('.dev'); if (h) count(h.dataset.hero, act === 'inc' ? 1 : -1, b); return }
    if (act === 'rinc') { e.stopPropagation(); count(b.dataset.id, 1, null); return }
    if (act === 'reset') { const id = b.closest('.dev')?.dataset.hero; const c = counters.get(id); if (c) setTotal(id, 0, `${c.name} reset to 0`); return }
    if (act === 'edit') { openSheet(focusId); return }
    if (act === 'new') { openSheet(null); return }
    if (act === 'retry') { scroller.innerHTML = '<div class="sk" style="height:282px;margin-top:70px;border-radius:28px"></div>'; load(); return }
    if (act === 'clear-ex') {
      const ids = ordered().filter((c) => c.sample).map((c) => c.id)
      const undo = removeCounters(ids)
      renderAll(true)
      toast(`Cleared ${plural(ids.length, 'example', 'examples')}`, undo)
      return
    }
    if (act === 'examples') { addSamples(); renderAll(true); return }
    if (act === 'cyc') {
      const list = ordered(), i = list.findIndex((c) => c.id === focusId)
      const n = list[(i + Number(b.dataset.v) + list.length) % list.length]
      if (n) { focusId = n.id; saveState({ focus: focusId }); renderAll(false) }
      return
    }
    if (b.dataset.preset) { const p = PRESETS[+b.dataset.preset]; if (p) { const c = addCounter(p); toast(`${c.name} added`, () => { removeCounters([c.id]); renderAll(false) }) } return }
    if (b.dataset.focus && b.dataset.focus !== focusId) {
      focusId = b.dataset.focus; saveState({ focus: focusId })
      renderAll(false)
      const h = scroller.querySelector('.dev'); if (h && !reduced) { h.style.animation = ''; }
      scroller.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
    }
  })

  scroller.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.row[data-focus]')) { e.preventDefault(); e.target.click() }
  })

  // "x min ago" + day rollover; stopped while paused.
  let tickT = 0
  function tick() {
    const k = keyOf(todayD())
    if (k !== today) { today = k; renderAll(false); return }
    const el = scroller.querySelector('[data-ago]'), c = counters.get(focusId)
    if (el && c) el.textContent = agoText(stats(c.id).last)
  }
  function startTick() { clearInterval(tickT); if (!ctx.paused) tickT = setInterval(tick, 30000) }
  cleanups.push(() => clearInterval(tickT))
  cleanups.push(ctx.onPause?.(() => { clearInterval(tickT); stopFx(); flush() }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { if (!loaded) return; tick(); startTick() }) || (() => {}))
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); renderAll(false); if (layer.classList.contains('show')) paintSheet() }) || (() => {}))

  // ───────────────────────── sheet (new / edit) ─────────────────────────
  let draft = null, editId = null, closeT = 0
  const STEPS = [1, 2, 5, 10, 25]
  function openSheet(id) {
    const c = id ? counters.get(id) : null
    if (id && !c) return
    editId = id
    draft = c ? { ...c, total: stats(c.id).total } : { name: '', color: COLS[counters.size % COLS.length].k, step: 1, goal: 0 }
    paintSheet()
    clearTimeout(closeT)
    layer.classList.add('show')
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
    if (!c) setTimeout(() => { try { sbody.querySelector('[data-f=name]')?.focus({ preventScroll: true }) } catch {} }, 360)
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    try { document.activeElement?.blur?.() } catch {}
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; draft = null; editId = null }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  function paintSheet() {
    if (!draft) return
    const qp = editId ? '' : `<div class="qp">${PRESETS.map((p, i) => `<button class="preset" data-sp="${i}" style="--pc:${ink(p.color)}"><i></i>${esc(p.name)}</button>`).join('')}</div>`
    sbody.innerHTML = `<h3>${editId ? 'Edit counter' : 'New counter'}</h3>${qp}
<label class="lab" for="tl-name">Name</label><input id="tl-name" class="inp" data-f="name" maxlength="40" autocomplete="off" enterkeyhint="done" placeholder="What are you counting?" value="${esc(draft.name)}">
<span class="lab">Color</span><div class="sws">${COLS.map((c) => `<button class="sw${draft.color === c.k ? ' on' : ''}" data-sc="${c.k}" style="--pc:${ink(c.k)}" aria-label="${c.n}"></button>`).join('')}</div>
<span class="lab">Each tap counts</span><div class="seg">${(STEPS.includes(draft.step) ? STEPS : [...STEPS.slice(0, 4), draft.step].sort((a, b) => a - b)).map((n) => `<button class="${draft.step === n ? 'on' : ''}" data-ss="${n}">+${n}</button>`).join('')}</div>
<span class="lab">Daily goal</span><div class="st"><button data-sg="-1" aria-label="Lower goal">${ic(I.minus)}</button><input class="inp" data-f="goal" inputmode="numeric" pattern="[0-9]*" placeholder="No goal" value="${draft.goal ? draft.goal : ''}"><button data-sg="1" aria-label="Raise goal">${ic(I.plus)}</button></div>
<p class="hint">${draft.goal ? `Confetti once a day when you reach ${nf.format(draft.goal)}.` : 'Optional — leave empty to just count.'}</p>
${editId ? `<label class="lab" for="tl-total">Current total</label><input id="tl-total" class="inp" data-f="total" inputmode="numeric" pattern="[0-9]*" value="${draft.total}"><p class="hint">Changes are logged in the history and can be undone.</p>` : ''}
<button class="save" data-sact="save">${editId ? 'Save' : 'Add counter'}</button>
${editId ? `<div class="acts"><button class="del" data-sact="delete">${ic(I.trash)}Delete counter</button></div>` : ''}`
    syncSave()
  }
  const syncSave = () => { const b = sbody.querySelector('.save'); if (b) b.disabled = !String(draft?.name || '').trim() }
  const intOf = (v) => { const n = parseInt(String(v).replace(/[^\d]/g, ''), 10); return isFinite(n) ? n : 0 }
  sbody.addEventListener('input', (e) => {
    const f = e.target.dataset?.f
    if (!f || !draft) return
    if (f === 'name') draft.name = e.target.value
    if (f === 'goal') draft.goal = Math.min(1e6, intOf(e.target.value))
    if (f === 'total') draft.total = e.target.value.trim() === '' ? null : Math.min(1e9, intOf(e.target.value))
    syncSave()
  })
  sbody.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur() })
  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('button')
    if (!b || !draft) return
    if (b.dataset.sp) { const p = PRESETS[+b.dataset.sp]; Object.assign(draft, p); paintSheet(); return }
    if (b.dataset.sc) { draft.color = b.dataset.sc; sbody.querySelectorAll('.sw').forEach((x) => x.classList.toggle('on', x === b)); return }
    if (b.dataset.ss) { draft.step = +b.dataset.ss; sbody.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b)); return }
    if (b.dataset.sg) {
      const unit = draft.step || 1
      const g = Math.max(0, (draft.goal || 0) + Number(b.dataset.sg) * unit)
      draft.goal = g
      const inp = sbody.querySelector('[data-f=goal]'); if (inp) inp.value = g ? g : ''
      const h = sbody.querySelector('.hint'); if (h) h.textContent = g ? `Confetti once a day when you reach ${nf.format(g)}.` : 'Optional — leave empty to just count.'
      return
    }
    if (b.dataset.sact === 'delete' && editId) {
      const c = counters.get(editId)
      const undo = removeCounters([editId])
      closeSheet(); renderAll(false)
      toast(`${c?.name || 'Counter'} deleted`, undo)
      return
    }
    if (b.dataset.sact === 'save') {
      const name = String(draft.name || '').trim().slice(0, 40)
      if (!name) return
      if (editId) {
        const c = counters.get(editId)
        if (!c) { closeSheet(); return }
        const before = stats(editId).total
        Object.assign(c, sanitizeCounter({ ...c, name, color: draft.color, step: draft.step, goal: draft.goal }))
        putCounter(c)
        const id = editId
        closeSheet(); renderAll(false)
        const want = draft.total
        if (want != null && want !== before) setTimeout(() => setTotal(id, want), 0)
      } else {
        const base = { name, color: draft.color, step: draft.step, goal: draft.goal }
        closeSheet()
        setTimeout(() => addCounter(base), 120)
      }
    }
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to top
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const start = (e) => {
      if (e.target.closest('input,.qp')) return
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
