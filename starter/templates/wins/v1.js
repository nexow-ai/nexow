// nexow:mobile-ready
// Wins — a small-wins log. Jot down what went right in a few taps (a suggestion, a category,
// how big it felt), watch this week's "skyline" grow one tile per win, star the ones worth
// keeping as highlights, and see the weekly counter climb toward a goal you set.
//
// STORAGE (ctx.store — one key per win, so two devices never clobber each other)
//   w:<id>    -> { id, t: text (≤140 chars), c: category id, s: size 1..3 (small/solid/big),
//                  d: LOCAL day YYYY-MM-DD, star: bool, at: ms created/edited, sample?: true }
//   settings  -> { goal: wins per week (1..50, default 7) }
//   meta      -> { seeded: true }   example wins are only ever added once
// ctx.state keeps UI prefs only: wk (week offset being viewed, 0 = this week).
// Weeks start on the device locale's first day (Sunday in the US, Monday in most of the world;
// Intl.Locale weekInfo, Monday when unknown). Dates are local calendar days.
// Nothing touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('wn')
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
  const lum = (h) => { const c = (hexRgb(h) || [0, 0, 0]).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] }
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
  const INK_DARK = '#1d0a12'
  // the readable ink (white or near-black) for text sitting on colour c
  const inkOn = (c) => (contrast(c, '#ffffff') >= contrast(c, INK_DARK) ? '#ffffff' : INK_DARK)
  // deepen c toward plum until white text on it reaches 4.5:1 (highlight cards keep white text)
  const deepen = (c) => { let k = 0, out = c; while (contrast(out, '#ffffff') < 4.5 && k < 0.7) { k += 0.03; out = mix(c, '#1a0610', k) } return out }
  // Categories: each win is a tile of its category's colour in the weekly skyline.
  const CATS = [
    { id: 'work', name: 'Work', l: '#4a63f0', d: '#8c9dff', icon: '<rect x="3.5" y="7.5" width="17" height="12" rx="2.5"/><path d="M9 7.5V5.8A1.8 1.8 0 0 1 10.8 4h2.4A1.8 1.8 0 0 1 15 5.8v1.7M3.5 12.5h17"/>' },
    { id: 'health', name: 'Health', l: '#0fa36b', d: '#4fdca2', icon: '<path d="M12 20s-7.5-4.4-7.5-10A4.3 4.3 0 0 1 12 7.6 4.3 4.3 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10z"/>' },
    { id: 'people', name: 'People', l: '#f2622e', d: '#ff9468', icon: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c.6-3.3 2.8-5.2 5.5-5.2s4.9 1.9 5.5 5.2"/><circle cx="16.8" cy="9.4" r="2.5"/><path d="M15.4 14.5c2.5-.4 4.6 1.2 5.1 4.6"/>' },
    { id: 'learn', name: 'Learning', l: '#0e98bf', d: '#4fd2f2', icon: '<path d="M3 9l9-4.5L21 9l-9 4.5z"/><path d="M7 11v4.5c1.6 1.4 3.2 2 5 2s3.4-.6 5-2V11M21 9v5"/>' },
    { id: 'home', name: 'Home', l: '#d99000', d: '#ffc53d', icon: '<path d="M4 11l8-6.5 8 6.5M6.5 9.5V19.5h11V9.5"/><path d="M10 19.5v-5h4v5"/>' },
    { id: 'self', name: 'Me time', l: '#9b3fe8', d: '#c58cff', icon: '<path d="M12 3.5l1.9 5 5.1.3-4 3.3 1.4 5-4.4-2.8-4.4 2.8 1.4-5-4-3.3 5.1-.3z"/>' }
  ]
  const CAT = Object.fromEntries(CATS.map((c) => [c.id, c]))
  let dark = false
  let PAL = {}
  const catCol = (id) => { const c = CAT[id] || CATS[0]; return dark ? c.d : c.l }
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: raspberry pink with a coral glow — confetti, not trophies-and-gold.
    const ac = dark ? '#ff5c93' : '#e0195f'
    const ac2 = dark ? '#ff9a6b' : '#ff6a3d'
    const bg = dark ? mix(bg0, '#2a0c1a', 0.38) : mix(bg0, '#fde9f0', 0.7)
    const sf = dark ? mix(bg, '#ffffff', 0.055) : '#ffffff'
    PAL = { ac, ac2, tx, bg, sf }
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.06),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.47),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#4a0d26', 0.1),
      '--ac': ac,
      '--ac2': ac2,
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.1),
      '--ac-ink': '#ffffff',
      // fills carrying white text use a deeper pair (≥4.3:1 mid-button) in both themes;
      // --grad-hi is the bright pair for the big counter and other text-free accents
      '--grad': 'linear-gradient(120deg, #d81458 0%, #ee4f22 100%)',
      '--grad-hi': `linear-gradient(120deg, ${ac} 0%, ${ac2} 100%)`,
      '--good': dark ? '#5ee0a8' : '#0f9467',
      '--bad': dark ? '#ff8a8a' : '#c92a2a',
      '--star': dark ? '#ffcc4d' : '#f0a500',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(80,10,40,.05), 0 8px 26px rgba(80,10,40,.075)',
      '--shadow-sm': dark ? 'none' : '0 1px 2px rgba(80,10,40,.06), 0 2px 6px rgba(80,10,40,.05)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--on-c': dark ? '#16060d' : '#ffffff',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(40,6,22,.32)'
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
  // first weekday as a JS getDay() index (0 = Sunday)
  const FIRST = (() => {
    try {
      const l = new Intl.Locale((typeof navigator !== 'undefined' && navigator.language) || LOC)
      const f = (l.getWeekInfo?.() || l.weekInfo)?.firstDay
      return f >= 1 && f <= 7 ? f % 7 : 1
    } catch { return 1 }
  })()
  const weekStart = (k) => { const d = parseKey(k); return keyOf(addDays(d, -((d.getDay() - FIRST + 7) % 7))) }
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'short', day: 'numeric' })
  const fmtMonD = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtWdL = new Intl.DateTimeFormat(LOC, { weekday: 'long' })
  const fmtNarrow = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many || one + 's'}`
  const SIZES = [null, { k: 'Small', h: 'A nudge forward' }, { k: 'Solid', h: 'Felt good' }, { k: 'Big', h: 'Proud of this' }]
  const MAXLEN = 140
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    left: '<path d="M14.5 6l-6 6 6 6"/>',
    right: '<path d="M9.5 6l6 6-6 6"/>',
    star: '<path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.6l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.5 2.5M15.2 15.2l2.5 2.5M6.3 17.7l2.5-2.5M15.2 8.8l2.5-2.5"/>',
    flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.4 2.5-5.4 3.6-8.3.3 2.3 1.6 3.4 2.6 3.9-.2-2.9 1-5.6 3.3-7.4-.3 3.2 1.4 4.8 2.6 6.6.9 1.4 1.4 2.9 1.4 4.9 0 3.9-3 6.5-7 6.5z"/>',
    trophy: '<path d="M8 4.5h8v5a4 4 0 0 1-8 0zM8 6.5H4.8c0 2.8 1.4 4.2 3.5 4.4M16 6.5h3.2c0 2.8-1.4 4.2-3.5 4.4M12 13.5v3.5M8.5 20h7M9.5 17h5v3h-5z"/>',
    target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".6" fill="currentColor"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    pen: '<path d="M4 20l1-4.2L15.6 5.2a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8.2 19z"/>'
  }
  const catIcon = (id) => ic((CAT[id] || CATS[0]).icon)
  const SUGGEST = [
    ['Finished the task I kept putting off', 'work', 2], ['Went for a walk outside', 'health', 1], ['Called a friend I missed', 'people', 2],
    ['Cooked a proper dinner', 'home', 1], ['Learned something new', 'learn', 1], ['Inbox down to zero', 'work', 1],
    ['Drank enough water today', 'health', 1], ['Said no to something', 'self', 2], ['Helped someone out', 'people', 1],
    ['Cleaned up a messy corner', 'home', 1], ['Read before bed', 'self', 1], ['Shipped it', 'work', 3],
    ['Made it to the gym', 'health', 2], ['Asked a good question in a meeting', 'work', 1], ['Took a real lunch break', 'self', 1]
  ]

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'wn-app'
  app.innerHTML = `
<style>
#root.wn{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.wn>#wn-app{overflow:hidden!important;min-height:0}
#wn-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#wn-app *{box-sizing:border-box}
#root #wn-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s}
#root #wn-app svg{max-height:none!important;max-width:none!important}
#root #wn-app h1,#root #wn-app h2,#root #wn-app h3,#root #wn-app p,#root #wn-app label,#root #wn-app li{overflow-wrap:normal}
#root #wn-app :is(.new,.cta,.nav,.compose,.sg,.cat,.sz,.save,.del,.iconbtn,.ghost,.step,.hl,.daych,.startog,.retry):active{transform:scale(.96)}
#wn-app .ic{width:20px;height:20px;flex:none}
#wn-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
/* header */
#wn-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#wn-app .hd .t{flex:1;min-width:0}
#wn-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden}
#wn-app .eyebrow .ic{width:15px;height:15px}
#wn-app h1{margin:2px 0 0;font-size:clamp(26px,8vw,31px);line-height:1.1;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wn-app .sub{margin-top:5px;color:var(--mu);font-size:14px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wn-app .sub b{color:var(--ac);font-weight:750}
#root #wn-app .new{width:48px;height:48px;border-radius:24px;flex:none;display:grid;place-items:center;background:var(--grad);color:#fff;box-shadow:0 6px 18px color-mix(in srgb,var(--ac) 42%,transparent);margin-bottom:2px}
#wn-app .new .ic{width:24px;height:24px}
/* example banner */
#wn-app .banner{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600;animation:wn-in .45s both}
#wn-app .banner span{flex:1;min-width:0;line-height:1.3}
#root #wn-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none;box-shadow:var(--shadow)}
/* hero: weekly counter + skyline */
#wn-app .hero{position:relative;margin-top:14px;padding:14px 16px 14px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:wn-in .5s both}
#wn-app .hero::before{content:"";position:absolute;right:-80px;top:-90px;width:260px;height:260px;border-radius:50%;background:radial-gradient(circle,color-mix(in srgb,var(--ac) 13%,transparent),transparent 68%);pointer-events:none}
#wn-app .hero .top{position:relative;display:flex;align-items:center;gap:6px}
#wn-app .hero .wl{flex:1;min-width:0;font-size:12.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #wn-app .nav{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;background:var(--sf2);color:var(--tx);flex:none}
#root #wn-app .nav[disabled]{opacity:.3}
#wn-app .nav .ic{width:18px;height:18px}
#wn-app .hero .mid{position:relative;display:flex;align-items:center;gap:12px;margin-top:4px}
#wn-app .hero .big{flex:1;min-width:0}
#wn-app .hero .cnt{display:flex;align-items:baseline;gap:8px;white-space:nowrap}
#wn-app .hero .cnt b{font-size:clamp(58px,19vw,74px);line-height:1;font-weight:850;letter-spacing:-.05em;background:var(--grad-hi);-webkit-background-clip:text;background-clip:text;color:transparent;padding-right:2px}
#wn-app .hero .cnt em{font-style:normal;font-size:21px;font-weight:750;color:var(--tx);letter-spacing:-.01em}
#wn-app .hero .dl{display:inline-flex;max-width:100%;overflow:hidden;text-overflow:ellipsis;align-items:center;gap:5px;margin-top:6px;height:26px;padding:0 10px;border-radius:13px;font-size:12.5px;font-weight:750;background:var(--sf2);color:var(--mu);white-space:nowrap}
#wn-app .hero .dl.up{color:var(--good);background:color-mix(in srgb,var(--good) 13%,transparent)}
#wn-app .hero .dl .ic{width:14px;height:14px}
#wn-app .ring{flex:none;width:96px;height:96px;position:relative}
#wn-app .ring>svg{display:block;width:96px;height:96px;transform:rotate(-90deg)}
#wn-app .ring .rv .ic{width:30px;height:30px;stroke-width:3}
#wn-app .ring .rv{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.05;text-align:center}
#wn-app .ring .rv b{font-size:20px;font-weight:850;letter-spacing:-.02em}
#wn-app .ring .rv small{font-size:10.5px;font-weight:750;color:var(--mu);text-transform:uppercase;letter-spacing:.03em;white-space:nowrap}
#wn-app .ring .arc{transition:stroke-dashoffset .9s cubic-bezier(.2,.8,.2,1)}
#wn-app .ring.done .rv b{color:var(--ac)}
#wn-app .sky{position:relative;display:grid;grid-template-columns:repeat(7,1fr);gap:7px;margin-top:10px;height:150px;align-items:end}
#wn-app .col{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;min-width:0}
#wn-app .stack{display:flex;flex-direction:column-reverse;align-items:stretch;gap:3px;width:100%;max-width:34px;flex:1 1 auto;justify-content:flex-start;min-height:0;padding-bottom:6px;position:relative}
#wn-app .tile{height:12px;border-radius:6px;flex:none;transform-origin:50% 100%}
#wn-app .tile.s3{box-shadow:inset 0 0 0 2px rgba(255,255,255,.38)}
#wn-app .tile.star{position:relative}
#wn-app .tile.star::after{content:"";position:absolute;right:-3px;top:-3px;width:8px;height:8px;border-radius:50%;background:var(--star);box-shadow:0 0 0 2px var(--sf)}
#wn-app .tile.drop{animation:wn-drop .62s cubic-bezier(.3,1.5,.5,1) both}
#wn-app .sky.anim .tile{animation:wn-pop .42s cubic-bezier(.3,1.4,.5,1) both}
#wn-app .more{flex:none;font-size:11px;font-weight:800;color:var(--mu);margin-bottom:2px}
#wn-app .col .ph{height:12px;border-radius:5px;border:1.5px dashed var(--hair);width:100%;max-width:34px;margin-bottom:6px;flex:none}
#wn-app .col .dn{flex:none;width:28px;height:24px;border-radius:12px;display:grid;place-items:center;font-size:12px;font-weight:800;color:var(--mu)}
#wn-app .col.today .dn{background:var(--grad);color:#fff}
#wn-app .col.fut .dn{opacity:.45}
#wn-app .hero .foot{position:relative;display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}
#wn-app .pillk{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:14px;background:var(--sf2);font-size:12.5px;font-weight:700;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
#wn-app .pillk .ic{width:14px;height:14px}
#wn-app .pillk i{width:8px;height:8px;border-radius:50%;flex:none}
/* composer */
#root #wn-app .compose{display:flex;align-items:center;gap:12px;width:100%;margin-top:12px;padding:8px 8px 8px 16px;min-height:60px;border-radius:30px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:left;animation:wn-in .5s .05s both}
#wn-app .compose span{flex:1;min-width:0;font-size:16px;font-weight:600;color:var(--mu);overflow:hidden;text-overflow:ellipsis}
#wn-app .compose .go{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--grad);color:#fff;flex:none}
#wn-app .quick{display:flex;gap:8px;overflow-x:auto;scrollbar-width:none;margin:2px -16px -12px;padding:8px 16px 14px;touch-action:pan-x pan-y;max-width:none!important}
#wn-app .quick::-webkit-scrollbar{display:none}
#root #wn-app .sg{flex:none;display:flex;align-items:center;gap:7px;height:38px;padding:0 13px 0 10px;border-radius:19px;background:var(--sf);border:var(--border);box-shadow:var(--shadow-sm);font-size:13.5px;font-weight:650;max-width:none!important}
#wn-app .sg i{width:9px;height:9px;border-radius:50%;flex:none}
/* sections */
#wn-app .sec{display:flex;align-items:baseline;gap:8px;margin:22px 4px 8px}
#wn-app .sec h3{flex:1;margin:0;font-size:19px;font-weight:800;letter-spacing:-.015em;white-space:nowrap}
#wn-app .sec small{font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap}
/* highlights strip */
#wn-app .hls{display:flex;gap:10px;overflow-x:auto;scrollbar-width:none;margin:-10px -16px -14px;padding:10px 16px 24px;scroll-snap-type:x mandatory;touch-action:pan-x pan-y;max-width:none!important}
#wn-app .hls::-webkit-scrollbar{display:none}
#root #wn-app .hl{position:relative;flex:none;width:208px;max-width:none!important;min-height:132px;padding:13px 14px 12px;border-radius:22px;color:#fff;text-align:left;display:flex;flex-direction:column;scroll-snap-align:start;overflow:hidden;white-space:normal;box-shadow:0 6px 14px color-mix(in srgb,var(--c) 26%,transparent)}
#wn-app .hl::after{content:"";position:absolute;right:-30px;top:-36px;width:110px;height:110px;border-radius:50%;background:rgba(255,255,255,.1);pointer-events:none}
#wn-app .hl .hk{display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;opacity:.92;white-space:nowrap}
#wn-app .hl .hk .ic{width:14px;height:14px}
#wn-app .hl p{flex:1;margin:8px 0 8px;font-size:16px;font-weight:750;line-height:1.28;letter-spacing:-.01em;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:break-word}
#wn-app .hl small{font-size:12.5px;font-weight:650;opacity:.88;white-space:nowrap}
#wn-app .hlempty{display:flex;align-items:center;gap:12px;padding:14px;border-radius:22px;border:1.5px dashed var(--hair);color:var(--mu);font-size:13.5px;font-weight:600}
#wn-app .hlempty .ic{color:var(--star);width:22px;height:22px}
/* feed */
#wn-app .day{margin-top:10px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:wn-in .5s both}
#wn-app .dh{display:flex;align-items:center;gap:8px;padding:11px 14px 3px}
#wn-app .dh b{flex:1;font-size:13px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#wn-app .dh small{font-size:12.5px;font-weight:700;color:var(--mu);white-space:nowrap}
#wn-app .row{display:flex;align-items:center;gap:11px;padding:8px 6px 8px 14px;min-height:58px}
#wn-app .row+.row{border-top:1px solid var(--hair)}
#wn-app .row.fresh{animation:wn-flash 1.2s ease-out both}
#wn-app .row .cic{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;flex:none;color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent)}
#wn-app .row .cic .ic{width:19px;height:19px}
#root #wn-app .row .body{flex:1;min-width:0;text-align:left;display:block;white-space:normal;padding:2px 0}
#wn-app .row .body b{display:block;font-size:15px;font-weight:650;line-height:1.3;overflow-wrap:break-word}
#wn-app .row .body small{display:flex;align-items:center;gap:6px;margin-top:2px;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap}
#wn-app .row .sp{display:inline-flex;gap:2px}
#wn-app .row .sp i{width:5px;height:5px;border-radius:50%;background:var(--c);opacity:.25}
#wn-app .row .sp i.on{opacity:1}
#wn-app .ex{display:inline-block;padding:0 5px;border-radius:5px;background:var(--ac-soft);color:var(--ac);font-size:10px;font-weight:800;letter-spacing:.04em;line-height:16px}
#root #wn-app .startog{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;flex:none;color:var(--mu)}
#root #wn-app .startog.on{color:var(--star)}
#wn-app .startog.on .ic{fill:currentColor}
#wn-app .startog.pop .ic{animation:wn-starpop .5s cubic-bezier(.3,1.6,.5,1)}
#wn-app .nofeed{padding:22px 18px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;color:var(--mu);font-size:14px;font-weight:600}
/* stats */
#wn-app .stats{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:22px}
#wn-app .st{padding:13px 14px 12px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0;animation:wn-in .5s both}
#wn-app .st .k{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden}
#wn-app .st .k .ic{width:15px;height:15px;color:var(--ac)}
#wn-app .st .v{margin-top:6px;font-size:25px;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wn-app .st .s{margin-top:2px;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wn-app .card{margin-top:10px;padding:10px 14px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#wn-app .ins{display:flex;align-items:center;gap:12px;padding:6px 0}
#wn-app .ins .ico{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;flex:none;background:var(--ac-soft);color:var(--ac)}
#wn-app .ins .tx{flex:1;min-width:0}
#wn-app .ins b{display:block;font-size:14.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wn-app .ins small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wn-app .goal{display:flex;align-items:center;gap:6px}
#wn-app .goal .gv{min-width:30px;text-align:center;font-size:18px;font-weight:800}
#root #wn-app .step{width:40px;height:40px;border-radius:14px;background:var(--sf2);color:var(--ac);display:grid;place-items:center;flex:none}
#root #wn-app .step[disabled]{opacity:.35}
#wn-app .mix{display:flex;height:10px;border-radius:5px;overflow:hidden;margin:8px 0 6px;gap:2px}
#wn-app .mix i{display:block;height:100%;min-width:4px}
#wn-app .leg{display:flex;flex-wrap:wrap;gap:4px 12px;padding-bottom:4px;font-size:12px;font-weight:650;color:var(--mu)}
#wn-app .leg span{display:flex;align-items:center;gap:5px;white-space:nowrap}
#wn-app .leg i{width:8px;height:8px;border-radius:50%}
#wn-app .note{margin:14px 6px 0;font-size:12px;color:var(--mu);text-align:center;line-height:1.4}
/* empty */
#wn-app .empty{position:relative;margin-top:14px;padding:22px 20px 20px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;text-align:center;animation:wn-in .5s both}
#wn-app .empty .art{position:relative;display:flex;justify-content:center;align-items:flex-end;gap:6px;height:78px;margin:6px auto 12px}
#wn-app .empty .art i{width:22px;border-radius:7px;animation:wn-pop .6s cubic-bezier(.3,1.4,.5,1) both}
#wn-app .empty h2{position:relative;margin:0;font-size:22px;font-weight:800;letter-spacing:-.015em}
#wn-app .empty p{position:relative;margin:6px auto 0;max-width:290px;font-size:14px;line-height:1.4;color:var(--mu)}
#wn-app .empty .acts{position:relative;display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap}
#root #wn-app .cta{height:48px;padding:0 20px;border-radius:24px;background:var(--grad);color:#fff;font-weight:800;font-size:15px;box-shadow:0 6px 18px color-mix(in srgb,var(--ac) 35%,transparent)}
#root #wn-app .cta.alt{background:var(--sf2);color:var(--ac);box-shadow:none}
/* skeleton + error */
#wn-app .sk{background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:wn-sh 1.3s linear infinite}
#wn-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#wn-app .err b{display:block;font-size:18px;font-weight:800}
#wn-app .err p{margin:6px 0 16px;color:var(--mu);font-size:14px}
#root #wn-app .retry{height:46px;padding:0 24px;border-radius:23px;background:var(--grad);color:#fff;font-weight:800}
/* sheet */
#root #wn-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important;overflow:hidden}
#root #wn-app .layer.show{display:block}
#wn-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#wn-app .layer.open .scrim{opacity:1}
#root #wn-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:94%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--sf);box-shadow:0 -10px 40px rgba(40,6,22,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);max-width:none!important}
#root #wn-app .layer.open .panel{transform:translateY(0)}
#root #wn-app .panel.drag{transition:none}
#wn-app .grab{display:grid;place-items:center;height:22px;flex:none;cursor:grab;touch-action:none}
#wn-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#wn-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 18px max(16px,env(safe-area-inset-bottom))}
#wn-app .shd{display:flex;align-items:center;gap:10px;padding:2px 0 8px;touch-action:none}
#wn-app .shd b{flex:1;font-size:20px;font-weight:800;letter-spacing:-.015em}
#root #wn-app .iconbtn{width:40px;height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none}
#wn-app .fld{position:relative;border-radius:20px;background:var(--sf2);padding:12px 14px 26px;border:2px solid transparent;transition:border-color .2s}
#wn-app .fld:focus-within{border-color:color-mix(in srgb,var(--ac) 55%,transparent)}
#root #wn-app textarea{display:block;width:100%;min-height:52px;max-height:120px;border:0;outline:0;background:none;color:var(--tx);resize:none;font:inherit;font-size:17px!important;font-weight:600;line-height:1.35;padding:0;user-select:text;-webkit-user-select:text}
#wn-app textarea::placeholder{color:var(--mu);opacity:.8}
#wn-app .fld .cc{position:absolute;right:14px;bottom:8px;font-size:12px;font-weight:700;color:var(--mu)}
#wn-app .fld .cc.hot{color:var(--bad)}
#wn-app .lbl{display:block;margin:14px 2px 7px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#wn-app .sgs{display:flex;gap:6px;margin:10px -18px 0;padding:0 18px 2px;overflow-x:auto;scrollbar-width:none;touch-action:pan-x;max-width:none!important}
#wn-app .sgs::-webkit-scrollbar{display:none}
#root #wn-app .sgs .sg{height:34px;padding:0 12px 0 9px;font-size:13px;box-shadow:none;background:var(--sf2);border:0}
#wn-app .cats{display:grid;grid-template-columns:repeat(3,1fr);gap:7px}
#root #wn-app .cat{display:flex;align-items:center;gap:7px;height:46px;padding:0 9px;border-radius:15px;background:var(--sf2);font-size:13.5px;font-weight:700;color:var(--tx);overflow:hidden}
#wn-app .cat .ic{width:17px;height:17px;color:var(--c)}
#wn-app .cat span{overflow:hidden;text-overflow:ellipsis}
#root #wn-app .cat.on{background:var(--c);color:var(--ink)}
#wn-app .cat.on .ic{color:var(--ink)}
#wn-app .szs{display:grid;grid-template-columns:repeat(3,1fr);gap:7px}
#root #wn-app .sz{height:58px;border-radius:16px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;font-size:13.5px;font-weight:750;color:var(--mu)}
#wn-app .sz .bars{display:flex;align-items:flex-end;gap:3px;height:16px}
#wn-app .sz .bars i{width:6px;border-radius:2px;background:currentColor;opacity:.3}
#wn-app .sz .bars i.on{opacity:1}
#root #wn-app .sz.on{background:var(--ac-soft);color:var(--ac);box-shadow:inset 0 0 0 2px var(--ac)}
#wn-app .days{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:0 -18px;padding:0 18px 2px;touch-action:pan-x;max-width:none!important}
#wn-app .days::-webkit-scrollbar{display:none}
#root #wn-app .daych{flex:none;width:50px;height:56px;border-radius:16px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1}
#wn-app .daych small{font-size:11.5px;font-weight:700;color:var(--mu)}
#wn-app .daych b{font-size:18px;font-weight:800}
#root #wn-app .daych.on{background:var(--grad);color:#fff}
#wn-app .daych.on small{color:inherit;opacity:.85}
#root #wn-app .hlt{display:flex;align-items:center;gap:12px;width:100%;margin-top:14px;padding:10px 12px 10px 14px;border-radius:18px;background:var(--sf2);text-align:left}
#wn-app .hlt .tx{flex:1;min-width:0}
#wn-app .hlt b{display:block;font-size:15px;font-weight:750}
#wn-app .hlt small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:normal}
#wn-app .hlt .ic{width:24px;height:24px;color:var(--mu)}
#wn-app .hlt.on .ic{color:var(--star);fill:currentColor}
#wn-app .tg{width:46px;height:28px;border-radius:14px;background:var(--hair);position:relative;flex:none;transition:background .2s}
#wn-app .tg::after{content:"";position:absolute;left:3px;top:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.2);transition:transform .22s cubic-bezier(.3,1.4,.5,1)}
#wn-app .hlt.on .tg{background:var(--star)}
#wn-app .hlt.on .tg::after{transform:translateX(18px)}
#wn-app .serr{min-height:18px;margin-top:8px;font-size:13px;color:var(--bad);text-align:center;font-weight:650}
#wn-app .sact{position:sticky;bottom:0;z-index:2;display:flex;gap:10px;margin-top:2px;padding:8px 0 4px;background:var(--sf)}
#root #wn-app .del{height:52px;padding:0 18px;border-radius:26px;color:var(--bad);background:color-mix(in srgb,var(--bad) 11%,transparent);font-weight:750;font-size:15px;display:flex;align-items:center;gap:6px}
#root #wn-app .save{flex:1;height:52px;border-radius:26px;background:var(--grad);color:#fff;font-weight:800;font-size:16.5px;transition:opacity .2s,transform .14s;box-shadow:0 6px 18px color-mix(in srgb,var(--ac) 32%,transparent)}
#root #wn-app .save[disabled]{opacity:.42;box-shadow:none}
/* toast + fx */
#root #wn-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:50px;border-radius:22px;background:#2a0b19;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #wn-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#wn-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:6px}
#root #wn-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ffb3cd;font-weight:750}
#wn-app .toast.noact{padding-right:16px}
#wn-app .toast.noact button{display:none}
#root #wn-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card (dashboard tile) */
#wn-app.compact .scroll{padding:10px 12px 10px;overflow:hidden}
#root #wn-app.compact :is(.banner,.compose,.quick,.sec,.hls,.hlempty,.day,.nofeed,.stats,.card,.note,.sub,.hero .foot,.hero .top .nav){display:none}
#wn-app.compact h1{font-size:20px}
#wn-app.compact .eyebrow{font-size:11px}
#root #wn-app.compact .new{width:40px;height:40px}
#wn-app.compact .hd{padding:0}
#wn-app.compact .hero{margin-top:8px;padding:10px 14px 10px;border-radius:22px}
#wn-app.compact .hero .cnt b{font-size:48px}
#wn-app.compact .hero .cnt em{font-size:17px}
#wn-app.compact .hero .dl{margin-top:4px}
#wn-app.compact .ring,#wn-app.compact .ring>svg{width:76px;height:76px}
#wn-app.compact .ring .rv b{font-size:16px}
#root #wn-app.compact .sky{height:88px;margin-top:6px;gap:6px}
#wn-app.compact .col .dn{height:20px;font-size:11px}
#wn-app.compact .empty{margin-top:10px;padding:14px}
#wn-app.compact .empty .art{zoom:.5;margin:0 auto 10px}
#wn-app.compact .empty p,#wn-app.compact .empty .cta.alt{display:none}
@keyframes wn-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes wn-pop{from{opacity:0;transform:scale(.4) translateY(8px)}to{opacity:1;transform:none}}
@keyframes wn-drop{0%{opacity:0;transform:translateY(-120px) scaleY(1.2)}55%{opacity:1}80%{transform:translateY(0) scaleY(.82)}100%{transform:none}}
@keyframes wn-flash{0%{background:color-mix(in srgb,var(--ac) 16%,transparent)}100%{background:transparent}}
@keyframes wn-starpop{0%{transform:scale(1)}40%{transform:scale(1.45) rotate(-12deg)}100%{transform:scale(1)}}
@keyframes wn-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){#wn-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Log a win"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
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
<div class="hd"><div class="t"><div class="sk" style="width:80px;height:12px;border-radius:6px"></div><div class="sk" style="width:220px;height:31px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:160px;height:12px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:48px;height:48px;border-radius:50%"></div></div>
<div class="sk" style="height:286px;margin-top:14px;border-radius:26px"></div>
<div class="sk" style="height:60px;margin-top:12px;border-radius:30px"></div>
<div class="sk" style="height:132px;margin-top:22px;border-radius:22px;width:70%"></div>`

  // ───────────────────────── one rAF loop (count tween + confetti) ─────────────────────────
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

  let tweenT = 0
  cleanups.push(() => clearTimeout(tweenT))
  function tweenNum(el, from, to) {
    const set = (v) => { el.textContent = nf.format(Math.round(v)) }
    if (reduced || from === to) { set(to); return }
    let t0 = 0
    const tk = { step(now) { if (!t0) t0 = now; const p = Math.min(1, (now - t0) / 700); set(from + (to - from) * (1 - Math.pow(1 - p, 3))); return p < 1 }, end() { set(to) } }
    for (const s of [...fx]) if (s.isTween) fx.delete(s)
    tk.isTween = true
    set(from); fx.add(tk); kick()
    // headless / backgrounded frames may never fire: land on the true value regardless
    clearTimeout(tweenT)
    tweenT = setTimeout(() => { if (fx.has(tk)) { fx.delete(tk); set(to) } }, 1100)
  }
  let fxCanvas = null
  function confetti(x, y, big) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    if (fxCanvas.width !== Math.round(W * dpr) || fxCanvas.height !== Math.round(H * dpr)) { fxCanvas.width = Math.round(W * dpr); fxCanvas.height = Math.round(H * dpr) }
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = [PAL.ac, PAL.ac2, '#ffcc4d', ...CATS.map((c) => (dark ? c.d : c.l))]
    const n = big ? 90 : 34
    const ps = Array.from({ length: n }, () => {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * (big ? Math.PI * 1.6 : Math.PI * 1.1), v = (big ? 5 : 3) + Math.random() * (big ? 8 : 5)
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, w: 5 + Math.random() * 5, h: 3 + Math.random() * 3, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.35, c: pal[(Math.random() * pal.length) | 0], life: 1, round: Math.random() < 0.3 }
    })
    let last = 0
    const burst = {
      step(now) {
        const dt = last ? Math.min(2.5, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          p.vy += 0.2 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= (big ? 0.008 : 0.013) * dt
          if (p.life <= 0 || p.y > H + 20) continue
          alive++
          g.save(); g.globalAlpha = Math.min(1, p.life * 1.5); g.fillStyle = p.c; g.translate(p.x, p.y); g.rotate(p.rot)
          if (p.round) { g.beginPath(); g.arc(0, 0, p.h * 0.75, 0, Math.PI * 2); g.fill() } else g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot * 1.7)) + 0.6)
          g.restore()
        }
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, H) }
    }
    // only one burst paints at a time: the newest replaces any still in flight
    for (const s of [...fx]) if (s.isBurst) { fx.delete(s) }
    burst.isBurst = true
    fx.add(burst); kick()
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
  const wins = new Map()
  let goal = 7
  let loaded = false
  let today = todayKey()
  let wk = Math.max(-520, Math.min(0, Math.round(Number(ctx.state?.wk) || 0)))
  let shownCount = null // last count painted in the hero, for the tween
  let animSky = true
  let dropId = null, freshId = null

  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  function sanitize(v) {
    if (!v || typeof v !== 'object' || !validKey(v.d)) return null
    const t = String(v.t ?? '').replace(/\s+/g, ' ').trim().slice(0, MAXLEN)
    if (!t) return null
    const id = /^[a-z0-9]{4,24}$/i.test(String(v.id || '')) ? String(v.id) : null
    if (!id) return null
    return { id, t, c: CAT[v.c] ? v.c : 'self', s: Math.max(1, Math.min(3, Math.round(Number(v.s) || 1))), d: v.d, star: !!v.star, at: Number(v.at) || 0, ...(v.sample ? { sample: true } : {}) }
  }
  async function put(w) {
    try { const ok = await ctx.store.put('w:' + w.id, w); if (ok === false) toast('Couldn’t save — check your connection') } catch { toast('Couldn’t save — check your connection') }
  }
  async function del(id) {
    try { await ctx.store.delete('w:' + id) } catch { toast('Couldn’t delete — try again') }
  }
  let goalT = 0
  function saveGoal() {
    clearTimeout(goalT)
    goalT = setTimeout(() => { ctx.store.put('settings', { goal }).catch(() => toast('Couldn’t save the goal')) }, 500)
  }
  cleanups.push(() => clearTimeout(goalT))

  // Example wins: two believable weeks, a few starred, one big one.
  function examples() {
    const plan = [
      [0, 'Finally fixed the leaky kitchen tap', 'home', 2, true],
      [0, 'Walked to work instead of driving', 'health', 1],
      [-1, 'Presented the Q4 plan — it landed', 'work', 3, true],
      [-1, 'Lunch with Maya after months', 'people', 2],
      [-2, 'Ran 5K without stopping', 'health', 3, true],
      [-3, 'Cleared every overdue email', 'work', 1],
      [-3, 'Finished chapter 4 of my Spanish book', 'learn', 1],
      [-4, 'Said no to a meeting that didn’t need me', 'self', 2],
      [-5, 'Batch-cooked lunches for the week', 'home', 1],
      [-6, 'Called Grandma for her birthday', 'people', 2, true],
      [-7, 'Got my first pull request merged', 'learn', 3],
      [-8, 'Slept before 11 three nights running', 'health', 1],
      [-9, 'Helped Sam move apartments', 'people', 1],
      [-10, 'Fixed the flaky test everyone ignored', 'work', 2]
    ]
    const T = today
    const base = Date.now()
    return plan.map(([off, t, c, s, star], i) => ({ id: 'ex' + pad(i) + 'w', t, c, s, d: shiftKey(T, off), star: !!star, at: base - i * 3600e3, sample: true }))
  }
  function seedExamples() {
    for (const w of examples()) { if (!wins.has(w.id)) { wins.set(w.id, w); put(w) } }
  }
  const hasSamples = () => [...wins.values()].some((w) => w.sample)

  async function load() {
    loaded = false
    try {
      const rows = await ctx.store.list()
      wins.clear()
      let seeded = false
      for (const r of rows || []) {
        const k = String(r?.key || '')
        if (k === 'meta') { seeded = !!r.value?.seeded; continue }
        if (k === 'settings') { const g = Math.round(Number(r.value?.goal)); if (g >= 1 && g <= 50) goal = g; continue }
        if (k.startsWith('w:')) { const w = sanitize(r.value); if (w) wins.set(w.id, w) }
      }
      if (!seeded) {
        if (!wins.size) seedExamples()
        ctx.store.put('meta', { seeded: true }).catch(() => {})
      }
      loaded = true
      renderAll(true)
    } catch (e) {
      scroller.innerHTML = `<div class="err" role="alert"><b>Couldn’t open your wins</b><p>${esc(e?.message || 'Storage is not reachable right now.')}</p><button class="retry" data-act="retry">Retry</button></div>`
    }
  }

  // ───────────────────────── derived numbers ─────────────────────────
  const byNewest = (a, b) => (a.d === b.d ? b.at - a.at : a.d < b.d ? 1 : -1)
  const all = () => [...wins.values()].sort(byNewest)
  const weekOf = (off) => { const s = shiftKey(weekStart(today), off * 7); return { s, e: shiftKey(s, 6) } }
  const inRange = (w, s, e) => w.d >= s && w.d <= e
  const winsIn = (s, e) => [...wins.values()].filter((w) => inRange(w, s, e))
  function streak() {
    const days = new Set([...wins.values()].map((w) => w.d))
    let k = days.has(today) ? today : shiftKey(today, -1), n = 0
    while (days.has(k)) { n++; k = shiftKey(k, -1) }
    return n
  }
  function bestWeek() {
    const m = new Map()
    for (const w of wins.values()) { const s = weekStart(w.d); m.set(s, (m.get(s) || 0) + 1) }
    let best = null
    for (const [s, n] of m) if (!best || n > best.n || (n === best.n && s > best.s)) best = { s, n }
    return best
  }
  function catMix(list) {
    const m = new Map()
    for (const w of list) m.set(w.c, (m.get(w.c) || 0) + 1)
    return CATS.map((c) => ({ c, n: m.get(c.id) || 0 })).filter((x) => x.n).sort((a, b) => b.n - a.n)
  }
  function greeting(nToday) {
    const h = new Date().getHours()
    if (nToday >= 3) return 'You’re on a roll'
    if (nToday >= 1) return 'Nice — keep going'
    return h < 12 ? 'What went right?' : h < 18 ? 'Any wins today?' : 'What went well?'
  }
  const dayLabel = (k) => k === today ? 'Today' : k === shiftKey(today, -1) ? 'Yesterday' : fmtLong.format(parseKey(k))

  function ringSvg(n) {
    const r = 40, C = 2 * Math.PI * r, p = Math.min(1, n / Math.max(1, goal))
    return `<svg viewBox="0 0 96 96" aria-hidden="true"><defs><linearGradient id="wn-rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${PAL.ac}"/><stop offset="1" stop-color="${PAL.ac2}"/></linearGradient></defs>
<circle cx="48" cy="48" r="${r}" fill="none" stroke="var(--sf2)" stroke-width="10"/>
<circle class="arc" cx="48" cy="48" r="${r}" fill="none" stroke="url(#wn-rg)" stroke-width="10" stroke-linecap="round" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - p)).toFixed(2)}" ${p === 0 ? 'opacity="0"' : ''}/></svg>`
  }
  function heroHtml(compact) {
    const { s, e } = weekOf(wk)
    const list = winsIn(s, e)
    const prev = weekOf(wk - 1), plist = winsIn(prev.s, prev.e)
    const n = list.length, pn = plist.length
    const done = n >= goal
    const maxTiles = compact ? 6 : 8
    // tile height: one unit per win (bigger wins are taller), scaled so the busiest day fits
    const WT = [0, 1, 1.4, 1.85]
    const cols = Array.from({ length: 7 }, (_, i) => { const k = shiftKey(s, i); return { k, dl: list.filter((w) => w.d === k).sort((a, b) => a.at - b.at) } })
    const skyMax = compact ? 88 : 150
    const avail = skyMax - 24 - 6 - 16
    let unit = compact ? 14 : 21
    for (const c of cols) {
      const v = c.dl.slice(0, maxTiles); if (!v.length) continue
      unit = Math.min(unit, (avail - 3 * (v.length - 1)) / v.reduce((a, w) => a + WT[w.s], 0))
    }
    unit = Math.max(4, unit)
    let tallest = 0
    for (const c of cols) { const v = c.dl.slice(0, maxTiles); if (v.length) tallest = Math.max(tallest, v.reduce((a, w) => a + Math.round(unit * WT[w.s]), 0) + 3 * (v.length - 1) + (c.dl.length > maxTiles ? 16 : 0)) }
    const skyH = compact ? skyMax : Math.max(96, Math.min(skyMax, tallest + 24 + 6 + 8))
    let sky = ''
    for (let i = 0; i < 7; i++) {
      const { k, dl } = cols[i]
      const fut = k > today
      let tiles = ''
      const vis = dl.slice(0, maxTiles)
      vis.forEach((w, j) => {
        const cls = `tile s${w.s}${w.star ? ' star' : ''}${w.id === dropId ? ' drop' : ''}`
        tiles += `<i class="${cls}" style="height:${Math.round(unit * WT[w.s])}px;border-radius:${Math.min(8, Math.round(unit * 0.4))}px;background:${catCol(w.c)};animation-delay:${w.id === dropId ? 0 : (i * 40 + j * 35)}ms"></i>`
      })
      const more = dl.length > maxTiles ? `<span class="more">+${dl.length - maxTiles}</span>` : ''
      sky += `<div class="col${k === today ? ' today' : ''}${fut ? ' fut' : ''}" data-k="${k}">${dl.length ? `${more}<div class="stack">${tiles}</div>` : `<div class="ph"></div>`}<span class="dn" title="${esc(fmtWdL.format(parseKey(k)))}">${esc(fmtNarrow.format(parseKey(k)))}</span></div>`
    }
    const label = wk === 0 ? 'This week' : wk === -1 ? 'Last week' : null
    const sd = parseKey(s), ed = parseKey(e)
    const range = sd.getMonth() === ed.getMonth() ? `${fmtMonD.format(sd)} – ${ed.getDate()}` : `${fmtMonD.format(sd)} – ${fmtMonD.format(ed)}`
    const diff = n - pn
    const vs = wk === 0 ? 'last week' : 'the week before'
    const dl = pn === 0 && n === 0 ? '' : pn === 0 ? `<span class="dl up">${ic(I.spark)}${wk === 0 ? 'Fresh start this week' : 'None the week before'}</span>` : diff > 0 ? `<span class="dl up">${ic('<path d="M7 14l5-5 5 5"/>')}${nf.format(diff)} more than ${vs}</span>` : diff === 0 ? `<span class="dl">Same as ${wk === 0 ? 'last week' : 'the week before'}</span>` : `<span class="dl">vs ${nf.format(pn)} ${wk === 0 ? 'last week' : 'the week before'}</span>`
    const mixL = catMix(list)
    const bigs = list.filter((w) => w.s === 3).length
    const foot = n ? `<div class="foot">${mixL[0] ? `<span class="pillk"><i style="background:${catCol(mixL[0].c.id)}"></i>Mostly ${esc(mixL[0].c.name)}</span>` : ''}${bigs ? `<span class="pillk">${ic(I.trophy)}${plural(bigs, 'big win')}</span>` : ''}${list.some((w) => w.star) ? `<span class="pillk" style="color:var(--star)">${ic(I.star)}<span style="color:var(--tx)">${plural(list.filter((w) => w.star).length, 'highlight')}</span></span>` : ''}</div>` : ''
    return `<div class="hero">
<div class="top"><button class="nav" data-act="wk-" aria-label="Previous week">${ic(I.left)}</button><div class="wl" style="text-align:center">${label ? `${esc(label)} · ` : ''}${esc(range)}</div><button class="nav" data-act="wk+" aria-label="Next week" ${wk >= 0 ? 'disabled' : ''}>${ic(I.right)}</button></div>
<div class="mid"><div class="big"><div class="cnt"><b class="num">${nf.format(n)}</b><em>${n === 1 ? 'win' : 'wins'}</em></div>${dl}</div>
<div class="ring${done ? ' done' : ''}">${ringSvg(n)}<div class="rv"><b>${done ? ic(I.check, 'ck') : `${nf.format(n)}/${nf.format(goal)}`}</b><small>${done ? 'Done' : 'Goal'}</small></div></div></div>
<div class="sky${animSky && !reduced ? ' anim' : ''}" style="height:${skyH}px" role="img" aria-label="${esc(plural(n, 'win'))} this week, by day">${sky}</div>${compact ? '' : foot}</div>`
  }

  function rowHtml(w) {
    const c = catCol(w.c)
    const sp = [1, 2, 3].map((i) => `<i class="${i <= w.s ? 'on' : ''}"></i>`).join('')
    return `<div class="row${w.id === freshId ? ' fresh' : ''}" style="--c:${c}"><span class="cic">${catIcon(w.c)}</span>
<button class="body" data-act="edit" data-id="${w.id}"><b>${esc(w.t)}</b><small>${esc((CAT[w.c] || CATS[0]).name)}<span class="sp" aria-label="${esc(SIZES[w.s].k)} win">${sp}</span>${w.sample ? '<span class="ex">EXAMPLE</span>' : ''}</small></button>
<button class="startog${w.star ? ' on' : ''}" data-act="star" data-id="${w.id}" aria-pressed="${w.star}" aria-label="${w.star ? 'Remove from highlights' : 'Add to highlights'}">${ic(I.star)}</button></div>`
  }

  function renderAll(fresh) {
    if (!loaded) return
    today = todayKey()
    const top = scroller.scrollTop
    const list = all()
    const compact = app.classList.contains('compact')
    const nToday = list.filter((w) => w.d === today).length
    const st = streak()
    const tw = weekOf(0), nWeek = winsIn(tw.s, tw.e).length
    let h = `<div class="hd"><div class="t"><div class="eyebrow">${ic(I.spark)}Wins</div><h1>${esc(greeting(nToday))}</h1>
<div class="sub">${nToday ? `<b>${plural(nToday, 'win')}</b> today` : esc(fmtLong.format(new Date()))}${st >= 2 ? ` · ${nf.format(st)}-day streak` : ''}</div></div>
<button class="new" data-act="log" aria-label="Log a win">${ic(I.plus)}</button></div>`
    if (hasSamples() && !compact) h += `<div class="banner"><span>These are example wins so you can look around.</span><button class="ghost" data-act="clear-ex">Clear examples</button></div>`
    if (!list.length) {
      const art = [[18, 'work'], [34, 'health'], [26, 'people'], [52, 'learn'], [40, 'home'], [64, 'self']].map(([hh, c], i) => `<i style="height:${hh}px;background:${catCol(c)};animation-delay:${i * 70}ms"></i>`).join('')
      h += `<div class="empty"><div class="art">${art}</div><h2>Stack up your small wins</h2><p>One line for anything that went right — finished, fixed, called, cooked. Watch your week grow tile by tile.</p>
<div class="acts"><button class="cta" data-act="log">Log a win</button><button class="cta alt" data-act="example">Try an example</button></div></div>`
      if (!compact) {
        h += `<div class="sec"><h3>Need a spark?</h3></div><div class="quick" style="flex-wrap:wrap;overflow:visible;margin:0;padding:0">${SUGGEST.slice(0, 6).map(([t, c, s], i) => `<button class="sg" data-act="quick" data-i="${i}"><i style="background:${catCol(c)}"></i>${esc(t)}</button>`).join('')}</div>`
      }
    } else {
      h += heroHtml(compact)
      animSky = false
      if (!compact) {
        h += `<button class="compose" data-act="log"><span>${nToday ? 'Another win? Add it…' : 'What went right today?'}</span><i class="go">${ic(I.plus)}</i></button>`
        const pick = SUGGEST.filter(([t]) => !list.some((w) => w.d === today && w.t === t)).slice(nToday % 5, nToday % 5 + 6)
        h += `<div class="quick">${pick.map(([t, c]) => `<button class="sg" data-act="quick" data-i="${SUGGEST.findIndex((x) => x[0] === t)}"><i style="background:${catCol(c)}"></i>${esc(t)}</button>`).join('')}</div>`
        // highlights
        const hl = list.filter((w) => w.star)
        h += `<div class="sec"><h3>Highlights</h3><small>${hl.length ? plural(hl.length, 'starred win') : ''}</small></div>`
        if (hl.length) {
          h += `<div class="hls">${hl.slice(0, 12).map((w) => { const c = deepen((CAT[w.c] || CATS[0]).l); return `<button class="hl" data-act="edit" data-id="${w.id}" style="--c:${c};background:linear-gradient(150deg,${c},${mix(c, '#1a0610', 0.3)})"><span class="hk">${catIcon(w.c)}${esc((CAT[w.c] || CATS[0]).name)}${w.s === 3 ? ' · Big win' : ''}</span><p>${esc(w.t)}</p><small>${esc(dayLabel(w.d))}${w.sample ? ' · Example' : ''}</small></button>` }).join('')}</div>`
        } else h += `<div class="hlempty">${ic(I.star)}<span>Tap the star on a win to keep it here — your best moments, one swipe away.</span></div>`
        // the viewed week's feed, by day
        const { s, e } = weekOf(wk)
        const wl = list.filter((w) => inRange(w, s, e))
        h += `<div class="sec"><h3>${wk === 0 ? 'This week' : wk === -1 ? 'Last week' : 'That week'}</h3><small>${plural(wl.length, 'win')}</small></div>`
        if (!wl.length) h += `<div class="nofeed">${wk === 0 ? 'Nothing logged yet this week — the first one’s the easiest.' : 'No wins logged that week.'}</div>`
        let cur = null, buf = []
        const flush = () => { if (!cur) return; h += `<div class="day"><div class="dh"><b>${esc(dayLabel(cur))}</b><small>${buf.length}</small></div>${buf.map(rowHtml).join('')}</div>` }
        for (const w of wl) { if (w.d !== cur) { flush(); cur = w.d; buf = [] } buf.push(w) }
        flush()
        // stats
        const bw = bestWeek()
        const m4 = catMix(winsIn(shiftKey(tw.s, -21), tw.e))
        h += `<div class="stats">
<div class="st"><div class="k">${ic(I.flame)}Streak</div><div class="v">${plural(st, 'day')}</div><div class="s">${st ? (nToday ? 'Including today' : 'Log today to keep it') : 'A win a day builds it'}</div></div>
<div class="st"><div class="k">${ic(I.trophy)}Best week</div><div class="v">${bw ? plural(bw.n, 'win') : '—'}</div><div class="s">${bw ? (bw.s === tw.s ? 'That’s this week!' : `Week of ${esc(fmtMonD.format(parseKey(bw.s)))}`) : 'Log a few wins'}</div></div>
<div class="st"><div class="k">${ic(I.spark)}All time</div><div class="v">${nf.format(list.length)}</div><div class="s">${plural(list.filter((w) => w.s === 3).length, 'big win')}</div></div>
<div class="st"><div class="k">${ic(I.target)}This week</div><div class="v">${Math.round(Math.min(1, nWeek / goal) * 100)}%</div><div class="s">${nWeek >= goal ? 'Goal reached' : `${plural(goal - nWeek, 'more win')} to go`}</div></div></div>`
        h += `<div class="card">
<div class="ins"><div class="ico">${ic(I.target)}</div><div class="tx"><b>Weekly goal</b><small>${esc(fmtWd.format(parseKey(tw.s)))} – ${esc(fmtWd.format(parseKey(tw.e)))} weeks</small></div><div class="goal"><button class="step" data-act="goal-" aria-label="Lower goal" ${goal <= 1 ? 'disabled' : ''}>${ic(I.minus)}</button><span class="gv">${nf.format(goal)}</span><button class="step" data-act="goal+" aria-label="Raise goal" ${goal >= 50 ? 'disabled' : ''}>${ic(I.plus)}</button></div></div>
${m4.length ? `<div style="padding:6px 0 2px;border-top:1px solid var(--hair)"><div class="ins" style="padding:4px 0 0"><div class="tx"><b>Where your wins come from</b><small>Last 4 weeks · ${plural(m4.reduce((a, x) => a + x.n, 0), 'win')}</small></div></div>
<div class="mix">${m4.map((x) => `<i style="flex:${x.n};background:${catCol(x.c.id)}"></i>`).join('')}</div>
<div class="leg">${m4.map((x) => `<span><i style="background:${catCol(x.c.id)}"></i>${esc(x.c.name)} ${nf.format(x.n)}</span>`).join('')}</div></div>` : ''}</div>`
        h += `<div class="note">Tap a win to edit it · everything stays in this widget</div>`
      }
    }
    scroller.innerHTML = h
    scroller.scrollTop = fresh ? 0 : top
    const num = scroller.querySelector('.hero .num')
    if (num) {
      const n = Number(num.textContent.replace(/\D/g, '')) || 0
      tweenNum(num, shownCount == null ? 0 : shownCount, n)
      shownCount = n
    }
    dropId = null; freshId = null
  }

  // ───────────────────────── interactions (main) ─────────────────────────
  function setWeek(n) {
    wk = Math.max(-520, Math.min(0, n)); ctx.setState({ wk }); animSky = true; shownCount = null; renderAll(false)
  }
  function toggleStar(id, btn) {
    const w = wins.get(id); if (!w) return
    const nw = { ...w, star: !w.star, at: Date.now() }
    wins.set(id, nw); put(nw)
    renderAll(false)
    const b = scroller.querySelector(`.startog[data-id="${id}"]`)
    if (b && nw.star) { b.classList.add('pop'); const r = b.getBoundingClientRect(), ar = app.getBoundingClientRect(); confetti(r.left - ar.left + r.width / 2, r.top - ar.top + r.height / 2, false) }
    toast(nw.star ? 'Added to highlights' : 'Removed from highlights')
  }
  scroller.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]'); if (!t) return
    const a = t.dataset.act
    if (a === 'retry') { scroller.innerHTML = '<div class="sk" style="height:286px;margin-top:40px;border-radius:26px"></div>'; load(); return }
    if (a === 'log') { openSheet(null); return }
    if (a === 'quick') { const s = SUGGEST[Number(t.dataset.i)]; if (s) openSheet(null, { t: s[0], c: s[1], s: s[2] }); return }
    if (a === 'edit') { openSheet(t.dataset.id); return }
    if (a === 'star') { toggleStar(t.dataset.id, t); return }
    if (a === 'wk-') { setWeek(wk - 1); return }
    if (a === 'wk+') { setWeek(wk + 1); return }
    if (a === 'goal-' || a === 'goal+') { goal = Math.max(1, Math.min(50, goal + (a === 'goal+' ? 1 : -1))); saveGoal(); renderAll(false); return }
    if (a === 'example') { seedExamples(); animSky = true; shownCount = null; renderAll(true); toast('Example wins added'); return }
    if (a === 'clear-ex') {
      const gone = [...wins.values()].filter((w) => w.sample)
      gone.forEach((w) => { wins.delete(w.id); del(w.id) })
      animSky = true; shownCount = null; renderAll(true)
      toast(`Cleared ${plural(gone.length, 'example')}`, () => { gone.forEach((w) => { wins.set(w.id, w); put(w) }); animSky = true; shownCount = null; renderAll(true) })
    }
  })

  // ───────────────────────── sheet: log / edit a win ─────────────────────────
  let draft = null, editing = false, closeT = 0, sugOff = 0, burstT = 0
  cleanups.push(() => clearTimeout(burstT))
  function openSheet(id, preset) {
    const ex = id ? wins.get(id) : null
    editing = !!ex
    const dflt = wk === 0 ? today : (() => { const { e } = weekOf(wk); return e < today ? e : today })()
    draft = ex ? { ...ex } : { id: newId(), t: preset?.t || '', c: preset?.c || 'work', s: preset?.s || 1, d: dflt, star: false }
    sugOff = Math.floor(Math.random() * SUGGEST.length)
    toastEl.classList.remove('on'); clearTimeout(toastT); undoFn = null
    paintSheet()
    clearTimeout(closeT)
    layer.classList.add('show')
    panel.style.transform = ''
    void panel.offsetHeight // commit the closed position so the slide-up transition runs
    layer.classList.add('open')
    sbody.scrollTop = 0
    const on = sbody.querySelector('.daych.on'), strip = sbody.querySelector('.days')
    if (on && strip) strip.scrollLeft = Math.max(0, on.offsetLeft - strip.clientWidth / 2 + on.clientWidth / 2)
  }
  function closeSheet() {
    const ta = sbody.querySelector('textarea'); if (ta) { try { ta.blur() } catch {} }
    layer.classList.remove('open')
    panel.style.transform = ''
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; draft = null; editing = false }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))

  function paintSheet() {
    if (!draft) return
    const days = []
    for (let i = 13; i >= 0; i--) days.push(shiftKey(today, -i))
    if (!days.includes(draft.d)) days.unshift(draft.d)
    const sugs = Array.from({ length: 6 }, (_, i) => SUGGEST[(sugOff + i) % SUGGEST.length])
    sbody.innerHTML = `<div class="shd"><b>${editing ? 'Edit win' : 'Log a win'}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="fld"><textarea rows="2" maxlength="${MAXLEN}" placeholder="What went right? Big or small…" aria-label="Your win" enterkeyhint="done" autocapitalize="sentences">${esc(draft.t)}</textarea><span class="cc"></span></div>
${editing ? '' : `<div class="sgs">${sugs.map(([t, c]) => `<button class="sg" data-sug="${SUGGEST.findIndex((x) => x[0] === t)}"><i style="background:${catCol(c)}"></i>${esc(t)}</button>`).join('')}</div>`}
<span class="lbl">Category</span>
<div class="cats">${CATS.map((c) => `<button class="cat${draft.c === c.id ? ' on' : ''}" data-cat="${c.id}" style="--c:${dark ? c.d : c.l};--ink:${inkOn(dark ? c.d : c.l)}" aria-pressed="${draft.c === c.id}">${ic(c.icon)}<span>${esc(c.name)}</span></button>`).join('')}</div>
<span class="lbl">How big did it feel?</span>
<div class="szs">${[1, 2, 3].map((s) => `<button class="sz${draft.s === s ? ' on' : ''}" data-sz="${s}" aria-pressed="${draft.s === s}"><span class="bars">${[1, 2, 3].map((j) => `<i class="${j <= s ? 'on' : ''}" style="height:${5 + j * 4}px"></i>`).join('')}</span>${SIZES[s].k}</button>`).join('')}</div>
<span class="lbl">When</span>
<div class="days">${days.map((k) => { const d = parseKey(k); return `<button class="daych${draft.d === k ? ' on' : ''}" data-day="${k}" aria-label="${esc(fmtLong.format(d))}"><small>${k === today ? 'Today' : esc(fmtWd.format(d))}</small><b>${d.getDate()}</b></button>` }).join('')}</div>
<button class="hlt${draft.star ? ' on' : ''}" data-s="star" aria-pressed="${draft.star}">${ic(I.star)}<span class="tx"><b>Make it a highlight</b><small>Starred wins get a card in Highlights</small></span><span class="tg"></span></button>
<div class="serr"></div>
<div class="sact">${editing ? `<button class="del" data-s="delete">${ic(I.trash)}Delete</button>` : ''}<button class="save" data-s="save">${editing ? 'Save changes' : 'Add win'}</button></div>`
    const ta = sbody.querySelector('textarea')
    const sync = () => {
      const len = ta.value.length
      const cc = sbody.querySelector('.cc'); cc.textContent = len > MAXLEN - 30 ? `${MAXLEN - len}` : ''; cc.classList.toggle('hot', len > MAXLEN - 10)
      sbody.querySelector('.save').disabled = !ta.value.trim()
      ta.style.height = 'auto'; ta.style.height = Math.min(120, Math.max(52, ta.scrollHeight)) + 'px'
    }
    ta.addEventListener('input', () => { draft.t = ta.value; sbody.querySelector('.serr').textContent = ''; sync() })
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveDraft() } })
    sync()
  }
  function saveDraft() {
    if (!draft) return
    const w = sanitize({ ...draft, sample: false, at: Date.now() }) // an edited example becomes the user's own
    if (!w) { sbody.querySelector('.serr').textContent = 'Write a few words about your win.'; sbody.querySelector('textarea')?.focus(); return }
    const wasEdit = editing
    const tw = weekOf(0)
    const before = winsIn(tw.s, tw.e).length
    const stBefore = streak()
    wins.set(w.id, w); put(w)
    closeSheet()
    // jump to the week the win belongs to, so its tile visibly drops in
    const off = Math.round((parseKey(weekStart(w.d)) - parseKey(weekStart(today))) / (7 * 864e5))
    if (off !== wk) { wk = Math.max(-520, Math.min(0, off)); ctx.setState({ wk }); shownCount = null; animSky = true }
    if (!wasEdit) dropId = w.id
    freshId = w.id
    renderAll(!wasEdit)
    if (wasEdit) { toast('Saved'); return }
    const after = winsIn(tw.s, tw.e).length, st = streak()
    const hitGoal = before < goal && after >= goal
    let msg = w.s === 3 ? 'Big win logged!' : 'Win logged'
    if (hitGoal) msg = `Weekly goal hit — ${plural(after, 'win')}!`
    else if (st > stBefore && [3, 7, 14, 21, 30, 50, 100].includes(st)) msg = `${nf.format(st)}-day streak!`
    const id = w.id
    toast(msg, () => { wins.delete(id); del(id); shownCount = null; renderAll(false) })
    const col = scroller.querySelector(`.sky .col[data-k="${w.d}"]`), ar = app.getBoundingClientRect()
    const r = col ? col.getBoundingClientRect() : null
    clearTimeout(burstT)
    burstT = setTimeout(() => confetti(r ? r.left - ar.left + r.width / 2 : ar.width / 2, r ? Math.max(40, r.bottom - ar.top - 40) : 200, hitGoal || w.s === 3), 380)
  }
  sbody.addEventListener('click', (e) => {
    if (!draft) return
    const b = e.target.closest('button'); if (!b) return
    if (b.dataset.sug != null) {
      const s = SUGGEST[Number(b.dataset.sug)]; if (!s) return
      draft.t = s[0]; draft.c = s[1]; draft.s = s[2]
      const keep = sbody.querySelector('.days')?.scrollLeft || 0
      paintSheet(); const d = sbody.querySelector('.days'); if (d) d.scrollLeft = keep
      return
    }
    if (b.dataset.cat) { draft.c = b.dataset.cat; sbody.querySelectorAll('.cat').forEach((x) => { const on = x.dataset.cat === draft.c; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on) }); return }
    if (b.dataset.sz) { draft.s = Number(b.dataset.sz); sbody.querySelectorAll('.sz').forEach((x) => { const on = Number(x.dataset.sz) === draft.s; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on) }); return }
    if (b.dataset.day) { draft.d = b.dataset.day; sbody.querySelectorAll('.daych').forEach((x) => x.classList.toggle('on', x.dataset.day === draft.d)); return }
    const s = b.dataset.s
    if (s === 'close') { closeSheet(); return }
    if (s === 'star') { draft.star = !draft.star; b.classList.toggle('on', draft.star); b.setAttribute('aria-pressed', draft.star); return }
    if (s === 'delete' && editing) {
      const old = wins.get(draft.id); if (!old) { closeSheet(); return }
      wins.delete(old.id); del(old.id); closeSheet(); shownCount = null; renderAll(false)
      toast('Win deleted', () => { wins.set(old.id, old); put(old); shownCount = null; renderAll(false) })
      return
    }
    if (s === 'save') saveDraft()
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar or the sheet header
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

  // ───────────────────────── clock: day rollover ─────────────────────────
  let tick = 0, lastStamp = ''
  const stamp = () => todayKey() + '|' + new Date().getHours()
  function startTick() {
    clearInterval(tick)
    lastStamp = stamp()
    tick = setInterval(() => { if (ctx.paused) return; const s = stamp(); if (s !== lastStamp) { lastStamp = s; if (!draft) renderAll(false) } }, 60000)
  }
  startTick()
  cleanups.push(() => clearInterval(tick))
  const offPause = ctx.onPause?.(() => { clearInterval(tick); tick = 0; cancelAnimationFrame(raf); raf = 0 })
  const offResume = ctx.onResume?.(() => { startTick(); if (loaded && stamp() !== lastStamp && !draft) renderAll(false); kick() })
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); if (loaded) { if (draft) paintSheet(); renderAll(false) } })
  cleanups.push(() => { try { offPause?.() } catch {} try { offResume?.() } catch {} try { offTheme?.() } catch {} })

  // ───────────────────────── go ─────────────────────────
  await load()
}
