// nexow:mobile-ready
// Savings Goals — every goal is a glass jar that fills as you put money in. A shelf of jars,
// a hero with the total saved and a six-month deposit history, and per-goal pacing: what you
// need to put away each month to make your date, or when you'll get there at your pace.
// Deposits drop a coin into the jar; crossing 25 / 50 / 75 / 100 % throws confetti.
//
// STORAGE (ctx.store — one key per user-authored item, merge-friendly across devices)
//   goal:<id> -> { id, name, target: cents, color: 0-7, deadline: 'YYYY-MM-DD' | null,
//                  createdAt: ms, sample?: true }
//   dep:<id>  -> { id, goal: goal id, amount: cents (negative = withdrawal),
//                  date: 'YYYY-MM-DD', note: string, at: ms, sample?: true }
//   meta      -> { seeded: true }   first-run examples are only ever added once
// ctx.state keeps UI prefs only: currency.
// Nothing touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('sgl')
  root.innerHTML = ''
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  let alive = true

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
  const JAR = [
    { name: 'Violet', c: '#8b5cf6', l: '#c4b5fd' },
    { name: 'Amber', c: '#f59e0b', l: '#fcd34d' },
    { name: 'Teal', c: '#14b8a6', l: '#5eead4' },
    { name: 'Rose', c: '#f43f5e', l: '#fda4af' },
    { name: 'Blue', c: '#3b82f6', l: '#93c5fd' },
    { name: 'Green', c: '#22c55e', l: '#86efac' },
    { name: 'Pink', c: '#ec4899', l: '#f9a8d4' },
    { name: 'Orange', c: '#f97316', l: '#fdba74' }
  ]
  const jarOf = (g) => JAR[(Number(g?.color) || 0) % JAR.length]
  let dark = false
  const app = document.createElement('div')
  app.id = 'sg-app'
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: plum violet chrome, gold for money moving in.
    const ac = dark ? '#a78bfa' : '#6d3ee8'
    const gold = dark ? '#fbbf24' : '#d99a00'
    const bg = dark ? mix(bg0, '#140d26', 0.6) : mix(bg0, '#eee8fc', 0.78)
    const sf = dark ? mix(bg, '#ffffff', 0.055) : '#ffffff'
    const v = {
      '--bg': bg, '--sf': sf, '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.06),
      '--tx': tx, '--mu': mix(tx, bg, 0.48), '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#2a1660', 0.09),
      '--ac': ac, '--ac-ink': dark ? '#1b1036' : '#ffffff', '--ac-tx': dark ? '#c4b5fd' : '#5b2fd6',
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.1),
      '--gold': gold, '--gold-soft': dark ? mix(bg, gold, 0.2) : mix('#ffffff', gold, 0.16),
      '--good': dark ? '#4ade80' : '#15803d', '--warn': dark ? '#fbbf24' : '#b45309', '--bad': dark ? '#f87171' : '#dc2626',
      '--glass': dark ? 'rgba(255,255,255,.05)' : 'rgba(109,62,232,.045)',
      '--glass-line': dark ? 'rgba(255,255,255,.28)' : 'rgba(42,22,96,.2)',
      '--lid': dark ? mix(bg, '#ffffff', 0.24) : mix('#ffffff', '#2a1660', 0.2),
      '--shelf': dark ? mix(bg, '#ffffff', 0.035) : mix('#ffffff', ac, 0.05),
      '--shadow': dark ? 'none' : '0 1px 2px rgba(42,22,96,.05), 0 10px 28px -6px rgba(42,22,96,.13)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--toast-ac': dark ? '#6d3ee8' : '#fbbf24',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(26,12,60,.34)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY', 'INR', 'BRL', 'MXN', 'SEK', 'SGD']
  let CUR = CURRENCIES.includes(ctx.state?.currency) ? ctx.state.currency : 'USD'
  let MONEY, MONEY0
  const setCurrency = (code) => {
    CUR = CURRENCIES.includes(code) ? code : 'USD'
    MONEY = new Intl.NumberFormat(LOC, { style: 'currency', currency: CUR })
    MONEY0 = new Intl.NumberFormat(LOC, { style: 'currency', currency: CUR, maximumFractionDigits: 0, minimumFractionDigits: 0 })
  }
  setCurrency(CUR)
  const money = (c) => ((Math.abs(c) % 100 === 0 || CUR === 'JPY') ? MONEY0 : MONEY).format((c || 0) / 100)
  const money0 = (c) => MONEY0.format(Math.round((c || 0) / 100))
  const signed = (c) => (c >= 0 ? '+' : '−') + money(Math.abs(c))
  const curSym = () => MONEY0.formatToParts(0).find((p) => p.type === 'currency')?.value || CUR
  const MON = new Intl.DateTimeFormat(LOC, { month: 'short' })
  const MONY = new Intl.DateTimeFormat(LOC, { month: 'short', year: 'numeric' })
  const MONLONG = new Intl.DateTimeFormat(LOC, { month: 'long', year: 'numeric' })
  const DAYF = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const DAYFY = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', year: 'numeric' })
  const pad = (n) => String(n).padStart(2, '0')
  const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseDay = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1) }
  const todayISO = () => isoDay(new Date())
  const dayLabel = (iso) => {
    const t = todayISO()
    if (iso === t) return 'Today'
    const y = new Date(); y.setDate(y.getDate() - 1)
    if (iso === isoDay(y)) return 'Yesterday'
    const d = parseDay(iso)
    return (d.getFullYear() === new Date().getFullYear() ? DAYF : DAYFY).format(d)
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2))
  const parseCents = (str) => {
    let s = String(str ?? '').replace(/[^\d.,]/g, '')
    if (!s) return 0
    const m = s.match(/[.,](\d{1,2})$/)
    s = m ? s.slice(0, m.index).replace(/[.,]/g, '') + '.' + m[1] : s.replace(/[.,]/g, '')
    const n = Number(s)
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN
  }
  const centsInput = (c) => (c ? (c / 100).toFixed(2).replace(/\.00$/, '') : '')
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
    minus: '<path d="M5 12h14"/>', cal: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>',
    trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>', pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/>'
  }

  // ───────────────────────── loop: tweens + confetti (one rAF, idle when still) ─────────────────────────
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const tweens = new Map()
  let parts = []
  let fx = null, fxc = null
  let raf = 0
  function frame(now) {
    raf = 0
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    if (parts.length && fx) {
      const w = fx.width, h = fx.height
      fxc.clearRect(0, 0, w, h)
      parts = parts.filter((q) => q.y < h + 20 && q.life > 0)
      for (const q of parts) {
        q.vy += q.g; q.vx *= 0.992; q.x += q.vx; q.y += q.vy; q.r += q.vr; q.life -= 1
        fxc.save(); fxc.translate(q.x, q.y); fxc.rotate(q.r); fxc.globalAlpha = Math.min(1, q.life / 40)
        fxc.fillStyle = q.c
        if (q.coin) { fxc.beginPath(); fxc.ellipse(0, 0, q.s, q.s * Math.abs(Math.cos(q.r * 2)) + 1, 0, 0, 7); fxc.fill() } else fxc.fillRect(-q.s / 2, -q.s / 4, q.s, q.s / 2)
        fxc.restore()
      }
      if (!parts.length) fxc.clearRect(0, 0, w, h)
    }
    if ((tweens.size || parts.length) && !ctx.paused && alive) raf = requestAnimationFrame(frame)
  }
  const kick = () => { if (!raf && !ctx.paused && alive) raf = requestAnimationFrame(frame) }
  function tween(key, from, to, apply, dur = 800) {
    if (reduced || ctx.paused || from === to) { tweens.delete(key); apply(to); return }
    tweens.set(key, { from, to, apply, dur, start: 0 }); kick()
  }
  function flushTweens() { for (const t of tweens.values()) t.apply(t.to); tweens.clear() }
  function confetti(colors, big) {
    if (reduced || ctx.paused || !alive) return
    if (!fx) {
      fx = document.createElement('canvas'); fx.className = 'fx'
      app.appendChild(fx); fxc = fx.getContext('2d')
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const r = app.getBoundingClientRect()
    fx.width = Math.round(r.width * dpr); fx.height = Math.round(r.height * dpr)
    const n = big ? 140 : 70
    const pal = [...colors, dark ? '#fbbf24' : '#e8a800', dark ? '#a78bfa' : '#7c4dff']
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.6
      const sp = (big ? 9 : 7) * dpr * (0.55 + Math.random() * 0.6)
      parts.push({ x: fx.width / 2 + (Math.random() - 0.5) * 60 * dpr, y: fx.height * 0.42, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: 0.2 * dpr, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, s: (5 + Math.random() * 6) * dpr, c: pal[i % pal.length], coin: i % 5 === 0, life: 110 + Math.random() * 60 })
    }
    kick()
  }

  // ───────────────────────── styles ─────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.sgl{overflow:hidden!important;padding-bottom:0!important;touch-action:auto}
#root.sgl>#sg-app{overflow:hidden!important;overflow:clip!important;min-height:0}
#root.sgl #sg-app .layer{overflow:hidden;overflow:clip}
#root.sgl #sg-app *{overflow-wrap:normal}
#root.sgl #sg-app svg{max-height:none!important;max-width:none!important}
#root.sgl #sg-app canvas.fx{max-width:none!important;max-height:none!important}
#sg-app{position:relative;display:flex;flex-direction:column;height:100%;width:100%;color:var(--tx);background:var(--bg);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  -webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#sg-app .mu{color:var(--mu)}
#sg-app.busy .top .ib{opacity:.35;pointer-events:none}
#root.sgl #sg-app button{font:inherit;font-size:15px;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;
  -webkit-user-select:none;user-select:none;transition:transform .15s cubic-bezier(.3,.7,.4,1.4),background .2s,opacity .2s;touch-action:manipulation}
#sg-app button:active{transform:scale(.96)}
#root.sgl #sg-app .ib{width:44px;height:44px;min-width:44px;min-height:44px;border-radius:15px;display:grid;place-items:center;flex:0 0 44px}
#root.sgl #sg-app .ib.solid{background:var(--ac);color:var(--ac-ink);box-shadow:0 6px 16px -6px color-mix(in srgb,var(--ac) 70%,transparent)}
#sg-app .top{display:flex;align-items:center;gap:6px;padding:12px 12px 4px 18px;flex:0 0 auto}
#sg-app .ttl{flex:1;min-width:0}
#sg-app .ttl h1{margin:0;font-size:24px;font-weight:800;letter-spacing:-.025em;white-space:nowrap}
#sg-app .ttl small{display:block;font-size:13px;font-weight:600;color:var(--mu);margin-top:1px;white-space:nowrap}
#sg-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:8px 16px calc(96px + env(safe-area-inset-bottom))}
#sg-app .card{background:var(--sf);border-radius:24px;box-shadow:var(--shadow);border:var(--border);padding:18px;margin-bottom:14px}
#sg-app .ban{display:flex;align-items:center;gap:10px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--gold-soft);margin-bottom:12px;font-size:13.5px;font-weight:600;line-height:1.3}
#sg-app .ban span{flex:1;min-width:0}
#root.sgl #sg-app .ban button{min-height:36px;padding:0 14px;border-radius:12px;background:var(--sf);font-size:13.5px;font-weight:700;white-space:nowrap;flex:0 0 auto}
#sg-app .tag{display:inline-block;font-size:9.5px;font-weight:800;letter-spacing:.08em;padding:3px 6px;border-radius:6px;background:var(--gold-soft);color:var(--warn);vertical-align:2px}
/* hero */
#sg-app .hero{position:relative;overflow:hidden;padding:20px 18px 16px}
#sg-app .hero::after{content:"";position:absolute;right:-70px;top:-80px;width:230px;height:230px;border-radius:50%;pointer-events:none;
  background:radial-gradient(circle,color-mix(in srgb,var(--gold) 26%,transparent),transparent 68%)}
#sg-app .lbl{font-size:13px;font-weight:700;color:var(--mu);letter-spacing:.01em}
#sg-app .big{font-size:42px;font-weight:850;letter-spacing:-.035em;line-height:1.05;margin:4px 0 4px;white-space:nowrap;position:relative}
#sg-app .of{font-size:14px;color:var(--mu);font-weight:600;position:relative}
#sg-app .of b{color:var(--tx)}
#sg-app .stack{display:flex;height:12px;border-radius:99px;background:var(--sf2);overflow:hidden;margin:14px 0 4px;gap:2px}
#sg-app .stack i{display:block;height:100%;transition:width .8s cubic-bezier(.2,.8,.2,1)}
#sg-app .stack i:first-child{border-radius:99px 0 0 99px}
#sg-app .months{position:relative;display:flex;align-items:flex-end;gap:8px;height:92px;margin-top:16px;padding-top:6px;border-top:1px solid var(--hair)}
#sg-app .mcol{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;gap:5px;min-width:0}
#sg-app .mcol .v{font-size:10.5px;font-weight:700;color:var(--mu);white-space:nowrap}
#sg-app .mcol .b{width:100%;max-width:34px;border-radius:8px 8px 4px 4px;background:color-mix(in srgb,var(--gold) 38%,var(--sf2));transform-origin:bottom;animation:sg-grow .7s cubic-bezier(.2,.8,.2,1) both}
#sg-app .mcol.now .b{background:linear-gradient(180deg,var(--gold),color-mix(in srgb,var(--gold) 70%,#ff7a00))}
#sg-app .mcol.now .v{color:var(--tx)}
#sg-app .mcol .m{font-size:11px;font-weight:700;color:var(--mu)}
#sg-app .mcol.now .m{color:var(--tx)}
#sg-app .mempty{position:absolute;left:0;right:0;top:34%;text-align:center;font-size:13px;font-weight:650;color:var(--mu)}
@keyframes sg-grow{from{transform:scaleY(.05)}}
/* shelf of jars */
#sg-app .sec{display:flex;align-items:baseline;justify-content:space-between;margin:20px 4px 10px}
#sg-app .sec h2{margin:0;font-size:17px;font-weight:800;letter-spacing:-.015em}
#sg-app .sec small{font-size:13px;font-weight:600;color:var(--mu)}
#sg-app .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
#root.sgl #sg-app .jc{position:relative;display:flex;flex-direction:column;align-items:stretch;text-align:left;background:var(--sf);border-radius:22px;box-shadow:var(--shadow);border:var(--border);padding:0 0 13px;overflow:hidden;width:100%}
#sg-app .jc .shelf{position:relative;height:122px;display:grid;place-items:end center;padding-bottom:6px;background:linear-gradient(180deg,transparent,var(--shelf))}
#sg-app .jc .shelf::after{content:"";position:absolute;left:14px;right:14px;bottom:6px;height:3px;border-radius:3px;background:var(--hair)}
#sg-app .jc .shelf svg{position:relative;z-index:1;margin:0 22px 5px 0}
#sg-app .jc .pct{position:absolute;right:10px;top:10px;font-size:12.5px;font-weight:800;padding:3px 7px;border-radius:99px;background:var(--sf);box-shadow:var(--shadow);border:var(--border)}
#sg-app .jc .done{position:absolute;left:10px;top:9px;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;background:var(--good);color:#fff}
#sg-app .jc .nm{display:flex;align-items:center;gap:6px;padding:9px 13px 0;font-size:15px;font-weight:750;letter-spacing:-.01em;white-space:nowrap;min-width:0}
#sg-app .jc .nm span:first-child{overflow:hidden;text-overflow:ellipsis;min-width:0}
#sg-app .jc .ex{position:absolute;left:10px;top:12px;z-index:2}
#sg-app .jc .done+.ex{top:40px}
#sg-app .jc .am{padding:2px 13px 0;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sg-app .jc .am b{font-weight:800}
#sg-app .jc .pace{margin:8px 13px 0;font-size:11.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--mu)}
#sg-app .jc .pace.ok{color:var(--good)}
#sg-app .jc .pace.behind{color:var(--warn)}
#root.sgl #sg-app .jc.add{display:grid;place-items:center;align-content:center;gap:8px;min-height:212px;background:color-mix(in srgb,var(--sf) 45%,transparent);box-shadow:none;border:2px dashed color-mix(in srgb,var(--ac) 32%,transparent);color:var(--ac-tx);font-weight:750;font-size:14.5px;padding:0}
#root.sgl #sg-app .jc.add.wide{grid-column:1/-1;min-height:64px;display:flex;flex-direction:row;align-items:center;justify-content:center;gap:12px}
#sg-app .jc.add.wide span{width:36px;height:36px;border-radius:12px}
#sg-app .jc.add span{width:46px;height:46px;border-radius:16px;display:grid;place-items:center;background:var(--ac-soft)}
#sg-app .stg{animation:sg-in .5s cubic-bezier(.2,.8,.2,1) both}
@keyframes sg-in{from{opacity:0;transform:translateY(10px) scale(.98)}}
/* jar internals */
#sg-app .liq{transition:transform 1.1s cubic-bezier(.25,.9,.25,1)}
#sg-app .slosh .wv1{animation:sg-wave 1.1s ease-in-out 2 alternate}
#sg-app .slosh .wv2{animation:sg-wave 1.4s ease-in-out 2 alternate-reverse}
@keyframes sg-wave{from{transform:translateX(0)}to{transform:translateX(-25px)}}
/* activity */
#sg-app .act{padding:6px 6px}
#sg-app .row{display:flex;align-items:center;gap:12px;padding:10px 10px;border-radius:16px}
#sg-app .coin{width:38px;height:38px;border-radius:50%;flex:0 0 38px;display:grid;place-items:center;color:#fff;font-weight:900;font-size:16px;box-shadow:inset 0 -3px 0 rgba(0,0,0,.14),inset 0 2px 0 rgba(255,255,255,.35)}
#sg-app .row .t{flex:1;min-width:0}
#sg-app .row .t b{display:block;font-size:14.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sg-app .row .t small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
#sg-app .row .a{font-weight:800;font-size:15px;white-space:nowrap}
#sg-app .row .a.pos{color:var(--good)}
#sg-app .row .a.neg{color:var(--bad)}
#root.sgl #sg-app .row .del{width:36px;height:36px;min-width:36px;border-radius:12px;display:grid;place-items:center;color:var(--mu);flex:0 0 36px}
/* bottom action */
#sg-app .dock{position:absolute;left:0;right:0;bottom:0;padding:12px 16px max(16px,env(safe-area-inset-bottom));background:linear-gradient(180deg,transparent,var(--bg) 40%);pointer-events:none;z-index:5}
#root.sgl #sg-app .cta{pointer-events:auto;display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:54px;border-radius:18px;background:var(--ac);color:var(--ac-ink);font-size:16.5px;font-weight:800;letter-spacing:-.01em;
  box-shadow:0 10px 26px -10px color-mix(in srgb,var(--ac) 80%,transparent);white-space:nowrap}
#root.sgl #sg-app .cta.alt{background:var(--sf2);color:var(--ac-tx);box-shadow:none}
#root.sgl #sg-app .cta[disabled]{opacity:.45}
/* empty / skeleton / error */
#sg-app .empty{text-align:center;padding:20px 8px 8px}
#sg-app .empty h3{margin:10px 0 6px;font-size:22px;font-weight:850;letter-spacing:-.02em}
#sg-app .empty p{margin:0 auto 18px;max-width:290px;font-size:14.5px;line-height:1.45;color:var(--mu)}
#sg-app .presets{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:0 0 14px;text-align:left}
#root.sgl #sg-app .pre{display:flex;align-items:center;gap:10px;padding:12px;min-height:58px;border-radius:18px;background:var(--sf);box-shadow:var(--shadow);border:var(--border);font-size:14px;font-weight:700;text-align:left}
#sg-app .pre i{width:12px;height:30px;border-radius:5px;flex:0 0 12px}
#sg-app .pre small{display:block;font-size:12px;font-weight:600;color:var(--mu)}
#sg-app .sk{border-radius:16px;background:linear-gradient(100deg,var(--sf2) 30%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 70%);background-size:300% 100%;animation:sg-sh 1.3s linear infinite}
@keyframes sg-sh{to{background-position:-150% 0}}
#sg-app .err{text-align:center;padding:60px 20px}
#sg-app .err b{display:block;font-size:18px;margin-bottom:6px}
#sg-app .err p{color:var(--mu);font-size:14px;margin:0 0 18px}
#root.sgl #sg-app .err button{min-height:48px;padding:0 26px;border-radius:16px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16px}
/* sheet */
#sg-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end;pointer-events:none}
#sg-app .layer.on{pointer-events:auto}
#sg-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .28s}
#sg-app .layer.on .scrim{opacity:1}
#root.sgl #sg-app .sheet{position:relative;max-width:none!important;max-height:92%!important;width:100%;display:flex;flex-direction:column;background:var(--sf);border-radius:28px 28px 0 0;
  transform:translateY(calc(100% + 64px));transition:transform .34s cubic-bezier(.2,.9,.25,1);box-shadow:0 -10px 40px rgba(0,0,0,.18);overflow:hidden}
#root.sgl #sg-app .layer.on .sheet{transform:translateY(0)}
#root.sgl #sg-app .sheet.drag{transition:none}
#sg-app .grab{flex:0 0 auto;padding:8px 0 0;touch-action:none}
#sg-app .grab::before{content:"";display:block;width:40px;height:5px;border-radius:5px;background:var(--hair);margin:0 auto}
#sg-app .sh{display:flex;align-items:center;gap:10px;padding:6px 10px 6px 20px;touch-action:none}
#sg-app .sh h3{flex:1;min-width:0;margin:0;font-size:19px;font-weight:800;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sg-app .sh .dot{width:12px;height:12px;border-radius:50%;flex:0 0 12px}
#sg-app .sb{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:4px 20px max(22px,env(safe-area-inset-bottom))}
#sg-app .gview{display:flex;gap:16px;align-items:center;margin:4px 0 14px}
#sg-app .gview .jw{position:relative;flex:0 0 132px;height:168px;display:grid;place-items:end center}
#sg-app .gview .jw b.p{position:absolute;left:0;right:0;top:78px;text-align:center;font-size:24px;font-weight:900;color:#fff;text-shadow:0 1px 6px rgba(0,0,0,.28);z-index:2;letter-spacing:-.02em;pointer-events:none}
#sg-app .gview .jw b.p.lo{color:var(--tx);text-shadow:none}
#sg-app .gview .info{flex:1;min-width:0}
#sg-app .gview .saved{font-size:32px;font-weight:850;letter-spacing:-.03em;line-height:1.05;white-space:nowrap}
#sg-app .gview .tgt{font-size:14px;font-weight:600;color:var(--mu);margin-top:3px}
#sg-app .chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;white-space:nowrap;overflow:hidden;margin-top:10px;padding:5px 10px;border-radius:99px;font-size:12.5px;font-weight:750;background:var(--sf2)}
#sg-app .chip.ok{background:color-mix(in srgb,var(--good) 15%,transparent);color:var(--good)}
#sg-app .chip.behind{background:color-mix(in srgb,var(--warn) 15%,transparent);color:var(--warn)}
#sg-app .coinfall{position:absolute;left:50%;top:-10px;width:26px;height:26px;margin-left:-13px;border-radius:50%;z-index:3;background:radial-gradient(circle at 35% 30%,#fff3b0,#f5b800 45%,#c98a00);box-shadow:inset 0 -2px 0 rgba(0,0,0,.2),inset 0 0 0 3px rgba(255,255,255,.28),0 2px 6px rgba(150,100,0,.35);
  animation:sg-drop .75s cubic-bezier(.5,0,.75,0) forwards}
@keyframes sg-drop{0%{transform:translateY(-40px) rotate(0) scale(1);opacity:0}15%{opacity:1}80%{opacity:1}100%{transform:translateY(var(--to,110px)) rotate(200deg) scale(.75);opacity:0}}
#sg-app .tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px}
#sg-app .tile{background:var(--sf2);border-radius:16px;padding:10px 10px 9px;min-width:0}
#sg-app .tile small{display:block;font-size:11.5px;font-weight:700;color:var(--mu);white-space:nowrap}
#sg-app .tile b{display:block;font-size:15.5px;font-weight:800;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sg-app .quick{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px}
#root.sgl #sg-app .q{min-height:48px;border-radius:15px;background:var(--gold-soft);font-weight:800;font-size:15px;white-space:nowrap}
#root.sgl #sg-app .q.more{background:var(--ac);color:var(--ac-ink)}
#sg-app .links{display:flex;justify-content:space-between;gap:8px;margin:2px 0 6px}
#root.sgl #sg-app .lk{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:0 6px;font-size:14px;font-weight:700;color:var(--ac-tx);white-space:nowrap}
#root.sgl #sg-app .lk.red{color:var(--bad)}
#sg-app .mh{display:flex;justify-content:space-between;margin:14px 4px 4px;font-size:12.5px;font-weight:750;color:var(--mu)}
#sg-app .none{padding:18px 6px;text-align:center;font-size:14px;color:var(--mu)}
/* forms */
#sg-app .seg{display:flex;background:var(--sf2);border-radius:14px;padding:3px;margin-bottom:14px}
#root.sgl #sg-app .seg button{flex:1;min-height:40px;border-radius:11px;font-size:14.5px;font-weight:750;color:var(--mu);white-space:nowrap}
#root.sgl #sg-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(0,0,0,.12)}
#sg-app .amt{display:flex;align-items:center;justify-content:center;gap:4px;margin:6px 0 12px}
#sg-app .amt span{font-size:34px;font-weight:800;color:var(--mu)}
#root.sgl #sg-app .amt input{width:1ch;min-width:0;max-width:260px!important;border:0;background:none;color:var(--tx);font:inherit;font-size:48px!important;font-weight:850;letter-spacing:-.03em;text-align:center;outline:none;padding:0;min-height:60px}
#sg-app .amt.out input{color:var(--bad)}
#sg-app .adds{display:flex;gap:8px;justify-content:center;margin-bottom:16px;flex-wrap:wrap}
#root.sgl #sg-app .adds button{min-height:38px;padding:0 13px;border-radius:12px;background:var(--sf2);font-size:14px;font-weight:750;white-space:nowrap}
#sg-app .fl{display:block;font-size:12.5px;font-weight:750;color:var(--mu);margin:0 4px 6px}
#root.sgl #sg-app .in{display:block;width:100%;min-height:48px;border-radius:14px;border:1.5px solid var(--hair);background:var(--sf2);color:var(--tx);font:inherit;font-size:16px!important;padding:0 14px;margin-bottom:14px;outline:none}
#sg-app .in:focus{border-color:var(--ac)}
#sg-app .pick{display:flex;gap:8px;overflow-x:auto;margin:0 -20px 14px;padding:2px 20px 4px;scrollbar-width:none}
#root.sgl #sg-app .pick{max-width:none!important}
#sg-app .pick::-webkit-scrollbar{display:none}
#root.sgl #sg-app .gp{display:inline-flex;align-items:center;gap:7px;flex:0 0 auto;min-height:40px;padding:0 14px 0 10px;border-radius:99px;background:var(--sf2);font-size:14px;font-weight:700;white-space:nowrap;border:1.5px solid transparent}
#root.sgl #sg-app .gp.on{border-color:var(--c);background:color-mix(in srgb,var(--c) 15%,transparent)}
#sg-app .gp i{width:12px;height:12px;border-radius:50%;flex:0 0 12px}
#sg-app .sw{display:grid;grid-template-columns:repeat(8,1fr);gap:8px;margin-bottom:20px;padding:0 3px}
#root.sgl #sg-app .sw button{width:100%;aspect-ratio:1;height:auto;min-width:0;min-height:0;max-width:40px!important;justify-self:center;border-radius:50%;display:grid;place-items:center}
#root.sgl #sg-app .sw button svg{color:#fff}
#root.sgl #sg-app .sw button.on{box-shadow:0 0 0 3px var(--sf),0 0 0 5.5px currentColor}
#sg-app .two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#sg-app .note{font-size:13px;color:var(--mu);line-height:1.45;margin:4px 4px 16px}
/* toast */
#sg-app .toast{position:absolute;left:16px;right:16px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;padding:12px 12px 12px 16px;border-radius:16px;
  background:var(--tx);color:var(--bg);font-size:14.5px;font-weight:650;transform:translateY(20px);opacity:0;transition:all .28s cubic-bezier(.2,.9,.3,1.2);pointer-events:none}
#sg-app .toast.on{transform:none;opacity:1;pointer-events:auto}
#sg-app .toast.up{bottom:auto;top:max(12px,env(safe-area-inset-top));transform:translateY(-20px)}
#sg-app .toast.up.on{transform:none}
#sg-app .toast span{flex:1;min-width:0}
#root.sgl #sg-app .toast button{min-height:34px;padding:0 12px;border-radius:10px;font-weight:800;font-size:14px;color:var(--toast-ac);white-space:nowrap}
#sg-app canvas.fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
@media (max-height:520px){#sg-app .ban,#sg-app .dock,#sg-app .months{display:none!important}#sg-app .top{padding-top:8px}#sg-app .ttl h1{font-size:21px}#sg-app .hero{padding:16px 18px 14px}#sg-app .big{font-size:36px}#sg-app .sec{margin-top:14px}#sg-app .scroll{padding-bottom:24px}}
@media (prefers-reduced-motion: reduce){#sg-app *{animation:none!important;transition:none!important}}
`
  app.appendChild(style)
  applyVars()
  root.appendChild(app)
  const offTheme = ctx.onThemeChange?.(() => { applyVars() })

  // ───────────────────────── jar drawing ─────────────────────────
  // viewBox 0 0 100 128: lid, neck, rounded body. The liquid group is drawn full and slid down
  // with a CSS transform so level changes animate without any JS loop.
  const BODY = 'M31 22h38v6c0 3.5 17 6 17 19v56c0 11-8 19-19 19H33c-11 0-19-8-19-19V47c0-13 17-15.5 17-19z'
  const TOP = 34, BOT = 122
  let jarN = 0
  function jarSVG(pct, j, h = 112, opts = {}) {
    const id = 'sgj' + ++jarN
    const p = Math.max(0, Math.min(1, pct))
    const dy = (BOT - TOP) * (1 - p) + (p > 0 && p < 0.03 ? -2 : p === 0 ? 8 : 0)
    const w = Math.round(h * 100 / 128)
    const wave = (y, a) => `M-30 ${y}q12.5 ${-a} 25 0t25 0t25 0t25 0t25 0t25 0t25 0V140H-30z`
    const bubbles = p > 0.12 ? [[38, 104, 2.4], [60, 92, 1.8], [50, 112, 1.5], [68, 108, 2.2], [44, 80, 1.4]].filter((b) => b[1] > TOP + dy + 6).map((b) => `<circle cx="${b[0]}" cy="${b[1]}" r="${b[2]}" fill="#fff" opacity=".35"/>`).join('') : ''
    const ticks = [0.25, 0.5, 0.75].map((t) => { const y = BOT - (BOT - TOP) * t; return `<path d="M78 ${y}h5" stroke="var(--glass-line)" stroke-width="1.6" stroke-linecap="round"/>` }).join('')
    return `<svg class="jar${opts.slosh ? ' slosh' : ''}" viewBox="0 0 100 128" width="${w}" height="${h}" aria-hidden="true">
<defs><clipPath id="${id}c"><path d="${BODY}"/></clipPath>
<linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${j.l}"/><stop offset=".55" stop-color="${j.c}"/><stop offset="1" stop-color="${mix(j.c, '#1a0b3a', 0.25)}"/></linearGradient></defs>
<path d="${BODY}" fill="var(--glass)"/>
<g clip-path="url(#${id}c)"><g class="liq" style="transform:translateY(${dy.toFixed(2)}px)">
<path class="wv2" d="${wave(TOP - 1, 3)}" fill="${j.l}" opacity=".55"/>
<path class="wv1" d="${wave(TOP + 1.5, 2.6)}" fill="url(#${id}g)"/>${bubbles}</g></g>
${ticks}
<path d="M22 52c0-4 2-7 5-9" stroke="#fff" stroke-opacity=".7" stroke-width="3.2" fill="none" stroke-linecap="round"/>
<path d="M21 62v34" stroke="#fff" stroke-opacity=".45" stroke-width="3.2" fill="none" stroke-linecap="round"/>
<path d="${BODY}" fill="none" stroke="var(--glass-line)" stroke-width="2.4"/>
<rect x="27" y="8" width="46" height="15" rx="5" fill="var(--lid)"/><path d="M33 13h34" stroke="#fff" stroke-opacity=".35" stroke-width="2" stroke-linecap="round"/>
<rect x="44" y="4" width="12" height="5" rx="2.5" fill="var(--lid)"/></svg>`
  }

  // ───────────────────────── data ─────────────────────────
  const goals = new Map() // id -> goal
  const deps = new Map() // id -> deposit
  let loaded = false
  const save = (k, v) => ctx.store.put(k, v).catch(() => { toast('Couldn’t save — check your connection') })
  const drop = (k) => ctx.store.delete(k).catch(() => { toast('Couldn’t delete — check your connection') })
  const normGoal = (v) => {
    if (!v || typeof v !== 'object' || !v.id || typeof v.name !== 'string') return null
    const target = Math.max(0, Math.round(Number(v.target) || 0))
    return { id: String(v.id), name: v.name.slice(0, 60), target, color: Math.abs(Math.round(Number(v.color) || 0)) % JAR.length, deadline: /^\d{4}-\d{2}-\d{2}$/.test(v.deadline || '') ? v.deadline : null, createdAt: Number(v.createdAt) || 0, ...(v.sample ? { sample: true } : {}) }
  }
  const normDep = (v) => {
    if (!v || typeof v !== 'object' || !v.id || !v.goal) return null
    const amount = Math.round(Number(v.amount) || 0)
    if (!amount) return null
    return { id: String(v.id), goal: String(v.goal), amount, date: /^\d{4}-\d{2}-\d{2}$/.test(v.date || '') ? v.date : todayISO(), note: String(v.note || '').slice(0, 80), at: Number(v.at) || 0, ...(v.sample ? { sample: true } : {}) }
  }
  const depsOf = (gid) => [...deps.values()].filter((d) => d.goal === gid).sort((a, b) => (b.date.localeCompare(a.date)) || (b.at - a.at))
  const savedOf = (gid) => { let s = 0; for (const d of deps.values()) if (d.goal === gid) s += d.amount; return Math.max(0, s) }
  const goalList = () => {
    const arr = [...goals.values()]
    return arr.sort((a, b) => {
      const ra = savedOf(a.id) >= a.target && a.target > 0, rb = savedOf(b.id) >= b.target && b.target > 0
      if (ra !== rb) return ra ? 1 : -1
      return a.createdAt - b.createdAt
    })
  }
  const hasSamples = () => [...goals.values()].some((g) => g.sample)
  const monthsBetween = (a, b) => (b - a) / (30.4375 * 864e5)
  function paceOf(g) {
    const saved = savedOf(g.id)
    const left = Math.max(0, g.target - saved)
    const pct = g.target > 0 ? saved / g.target : 0
    const now = new Date(); now.setHours(0, 0, 0, 0)
    const since = new Date(now); since.setDate(since.getDate() - 90)
    let recent = 0, first = null
    for (const d of deps.values()) {
      if (d.goal !== g.id) continue
      const t = parseDay(d.date)
      if (!first || t < first) first = t
      if (t >= since) recent += d.amount
    }
    const span = first ? Math.max(1, Math.min(3, monthsBetween(first, now) + 0.5)) : 3
    const avg = Math.max(0, recent / span)
    const out = { saved, left, pct, avg, need: 0, eta: null, status: 'idle', reached: g.target > 0 && left === 0 }
    if (out.reached) {
      let run = 0, when = null
      for (const d of [...depsOf(g.id)].reverse()) { run += d.amount; if (run >= g.target) { when = d.date; break } }
      out.when = when; out.status = 'done'; return out
    }
    if (avg > 0) { const e = new Date(now); e.setDate(e.getDate() + Math.round(left / avg * 30.4375)); out.eta = e }
    if (g.deadline) {
      const dl = parseDay(g.deadline)
      const m = monthsBetween(now, dl)
      if (m <= 0) { out.status = 'late'; out.need = left } else {
        out.need = left / Math.max(1, m)
        out.status = avg >= out.need * 0.95 ? 'ok' : 'behind'
      }
    } else out.status = avg > 0 ? 'pace' : 'idle'
    return out
  }
  function paceLine(g, P, long) {
    if (P.status === 'done') return { cls: 'ok', txt: `${svg(IC.check, 12, 3)} Reached${P.when ? ' ' + dayLabel(P.when) : ''}` }
    if (P.status === 'late') return { cls: 'behind', txt: long ? 'Target date passed' : `Past due · ${money0(P.left)} left` }
    if (P.status === 'ok') return { cls: 'ok', txt: long ? 'On track' : `On track for ${MONY.format(parseDay(g.deadline))}` }
    if (P.status === 'behind') return { cls: 'behind', txt: long ? 'Behind schedule' : `Needs ${money0(P.need)}/mo` }
    if (P.status === 'pace') return { cls: '', txt: long ? 'Steady pace' : `Est. ${MONY.format(P.eta)}` }
    return { cls: '', txt: 'No deposits yet' }
  }

  // ───────────────────────── examples ─────────────────────────
  function exampleSet() {
    const t = new Date()
    const ago = (days) => { const d = new Date(t); d.setDate(d.getDate() - days); return isoDay(d) }
    const ahead = (months) => { const d = new Date(t.getFullYear(), t.getMonth() + months, 1); return isoDay(d) }
    const now = Date.now()
    const G = [
      { id: uid(), name: 'Emergency fund', target: 600000, color: 2, deadline: ahead(10), createdAt: now - 3, sample: true },
      { id: uid(), name: 'Japan trip', target: 420000, color: 3, deadline: ahead(5), createdAt: now - 2, sample: true },
      { id: uid(), name: 'New laptop', target: 180000, color: 0, deadline: null, createdAt: now - 1, sample: true },
      { id: uid(), name: 'Concert tickets', target: 32000, color: 1, deadline: null, createdAt: now, sample: true }
    ]
    const D = []
    const add = (g, amount, days, note) => D.push({ id: uid(), goal: g.id, amount, date: ago(days), note, at: now - days * 864e5, sample: true })
    ;[[50000, 205, 'Opening deposit'], [30000, 175, 'Paycheck'], [30000, 145, 'Paycheck'], [30000, 115, 'Paycheck'], [-12000, 100, 'Car repair'], [30000, 85, 'Paycheck'], [45000, 55, 'Tax refund'], [30000, 25, 'Paycheck'], [20000, 3, 'Paycheck']].forEach(([a, d, n]) => add(G[0], a, d, n))
    ;[[40000, 160, 'Birthday money'], [25000, 130, ''], [25000, 100, ''], [35000, 70, 'Sold old bike'], [25000, 40, ''], [30000, 12, 'Side gig'], [8000, 1, 'Skipped takeout']].forEach(([a, d, n]) => add(G[1], a, d, n))
    ;[[20000, 120, ''], [15000, 80, ''], [10000, 50, ''], [12500, 20, 'Round-ups'], [6000, 6, '']].forEach(([a, d, n]) => add(G[2], a, d, n))
    ;[[10000, 60, ''], [12000, 30, ''], [10000, 9, 'Last bit!']].forEach(([a, d, n]) => add(G[3], a, d, n))
    return { G, D }
  }
  async function loadExamples() {
    const { G, D } = exampleSet()
    for (const g of G) goals.set(g.id, g)
    for (const d of D) deps.set(d.id, d)
    await Promise.all([...G.map((g) => save('goal:' + g.id, g)), ...D.map((d) => save('dep:' + d.id, d))])
  }
  function clearExamples() {
    const gs = [...goals.values()].filter((g) => g.sample)
    const ds = [...deps.values()].filter((d) => d.sample || gs.some((g) => g.id === d.goal))
    gs.forEach((g) => { goals.delete(g.id); drop('goal:' + g.id) })
    ds.forEach((d) => { deps.delete(d.id); drop('dep:' + d.id) })
    stagger = true; paint()
    toast('Examples cleared', () => {
      gs.forEach((g) => { goals.set(g.id, g); save('goal:' + g.id, g) })
      ds.forEach((d) => { deps.set(d.id, d); save('dep:' + d.id, d) })
      stagger = true; paint()
    })
  }

  // ───────────────────────── shell ─────────────────────────
  app.insertAdjacentHTML('beforeend', `
<header class="top"><div class="ttl"><h1>Savings Goals</h1><small class="sub">&nbsp;</small></div>
<button class="ib" data-act="settings" aria-label="Settings">${svg(IC.gear, 21)}</button>
<button class="ib solid" data-act="new-goal" aria-label="New goal">${svg(IC.plus, 22, 2.4)}</button></header>
<main class="scroll"></main>
<div class="dock"><button class="cta" data-act="deposit">${svg(IC.plus, 20, 2.6)} Add money</button></div>
<div class="layer" aria-hidden="true"><div class="scrim" data-act="close"></div><section class="sheet" role="dialog" aria-modal="true"><div class="grab"></div><div class="sh"></div><div class="sb"></div></section></div>
<div class="toast" role="status"><span></span><button>Undo</button></div>`)
  const scroller = app.querySelector('.scroll')
  const subEl = app.querySelector('.ttl small')
  const dock = app.querySelector('.dock')
  const layer = app.querySelector('.layer')
  const sheet = app.querySelector('.sheet')
  const shHead = app.querySelector('.sh')
  const shBody = app.querySelector('.sb')
  const toastEl = app.querySelector('.toast')

  // skeleton — painted before the first await
  scroller.innerHTML = `<div class="sk" style="height:206px;border-radius:24px;margin-bottom:14px"></div><div class="sk" style="height:20px;width:40%;margin:20px 4px 12px"></div>
<div class="grid"><div class="sk" style="height:212px;border-radius:22px"></div><div class="sk" style="height:212px;border-radius:22px"></div></div>`
  dock.style.visibility = 'hidden'

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, toastUndo = null
  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    const b = toastEl.querySelector('button')
    b.style.display = undo ? '' : 'none'
    toastUndo = undo || null
    toastEl.classList.toggle('up', !!sheetKind)
    toastEl.classList.add('on')
    clearTimeout(toastT); timers.delete(toastT)
    toastT = later(hideToast, undo ? 5000 : 2600)
  }
  function hideToast() { toastEl.classList.remove('on'); toastUndo = null }
  toastEl.querySelector('button').addEventListener('click', () => { const u = toastUndo; hideToast(); if (u) u() })

  // ───────────────────────── main paint ─────────────────────────
  let stagger = true
  let shownTotal = 0
  function paint() {
    if (!loaded) return
    const list = goalList()
    let total = 0, target = 0
    for (const g of list) { total += Math.min(savedOf(g.id), g.target || Infinity); target += g.target }
    const reached = list.filter((g) => g.target > 0 && savedOf(g.id) >= g.target).length
    subEl.textContent = list.length ? `${list.length} goal${list.length === 1 ? '' : 's'}${reached ? ` · ${reached} reached` : ''}` : 'Fill a jar, one deposit at a time'
    dock.style.visibility = list.length ? '' : 'hidden'
    if (!list.length) { paintEmpty(); return }
    const st = (i) => (stagger && !reduced ? ` stg" style="animation-delay:${Math.min(i, 8) * 55}ms` : '')
    // six months of net deposits
    const now = new Date()
    const months = []
    for (let i = 5; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push({ key: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`, d, sum: 0 }) }
    for (const d of deps.values()) { const m = months.find((x) => x.key === d.date.slice(0, 7)); if (m && goals.has(d.goal)) m.sum += d.amount }
    const maxM = Math.max(1, ...months.map((m) => m.sum))
    const short = (c) => { const v = Math.abs(c) / 100; const s = v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(Math.round(v)); return (c < 0 ? '−' : '') + s }
    const pctAll = target ? Math.round(total / target * 100) : 0
    const stack = list.map((g) => { const s = Math.min(savedOf(g.id), g.target); return s > 0 && target ? `<i style="width:${(s / target * 100).toFixed(2)}%;background:${jarOf(g).c}"></i>` : '' }).join('')
    const thisMonth = months[5].sum
    let html = ''
    if (hasSamples()) html += `<div class="ban${st(0)}"><span>These are <b>example goals</b> — poke around, then make your own.</span><button data-act="clear-ex">Clear</button></div>`
    html += `<section class="card hero${st(0)}"><div class="lbl">Saved so far</div><div class="big" data-total>${money0(shownTotal)}</div>
<div class="of"><b>${pctAll}%</b> of ${money0(target)} · ${thisMonth > 0 ? `<b style="color:var(--good)">+${money0(thisMonth)}</b> this month` : thisMonth < 0 ? `<b style="color:var(--bad)">−${money0(-thisMonth)}</b> this month` : 'nothing yet this month'}</div>
<div class="stack" role="img" aria-label="${pctAll}% of all goals saved">${stack}</div>
<div class="months" aria-label="Deposits over the last six months">${months.map((m, i) => `<div class="mcol${i === 5 ? ' now' : ''}"><span class="v">${m.sum ? short(m.sum) : ''}</span><span class="b" style="height:${Math.max(4, Math.max(0, m.sum) / maxM * 52).toFixed(1)}px;animation-delay:${i * 50}ms"></span><span class="m">${MON.format(m.d)}</span></div>`).join('')}${months.every((m) => !m.sum) ? '<div class="mempty">Your monthly deposits will stack up here</div>' : ''}</div></section>`
    html += `<div class="sec"><h2>Your jars</h2><small>Tap a jar to add money</small></div><div class="grid">`
    list.forEach((g, i) => {
      const P = paceOf(g), j = jarOf(g), pl = paceLine(g, P)
      html += `<button class="jc${st(i + 1)}" data-goal="${g.id}" aria-label="${esc(g.name)}, ${Math.round(P.pct * 100)}%">
<div class="shelf">${jarSVG(P.pct, j, 96)}${P.reached ? `<span class="done">${svg(IC.check, 14, 3)}</span>` : ''}${g.sample ? '<span class="tag ex" title="Example">EX</span>' : ''}<span class="pct">${Math.min(999, Math.round(P.pct * 100))}%</span></div>
<div class="nm"><span>${esc(g.name)}</span></div><div class="am"><b>${money0(P.saved)}</b> <span class="mu">of ${money0(g.target)}</span></div><div class="pace ${pl.cls}">${pl.txt}</div></button>`
    })
    html += `<button class="jc add${list.length % 2 === 0 ? ' wide' : ''}${st(list.length + 1)}" data-act="new-goal"><span>${svg(IC.plus, 24, 2.4)}</span>New goal</button></div>`
    const recent = [...deps.values()].filter((d) => goals.has(d.goal)).sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at).slice(0, 6)
    if (recent.length) {
      html += `<div class="sec"><h2>Recent activity</h2></div><section class="card act${st(list.length + 2)}">${recent.map((d) => rowHTML(d, false)).join('')}</section>`
    }
    scroller.innerHTML = html
    stagger = false
    const el = scroller.querySelector('[data-total]')
    const from = shownTotal
    shownTotal = total
    tween('total', from, total, (v) => { if (el.isConnected) el.textContent = money0(v) }, 900)
  }
  function rowHTML(d, withDel) {
    const g = goals.get(d.goal); const j = jarOf(g)
    const inn = d.amount > 0
    return `<div class="row"><span class="coin" style="background:${inn ? `linear-gradient(160deg,${j.l},${j.c})` : 'var(--sf2)'};${inn ? '' : 'color:var(--bad)'}">${svg(inn ? IC.plus : IC.minus, 18, 3)}</span>
<div class="t"><b>${withDel ? esc(d.note || (inn ? 'Deposit' : 'Withdrawal')) : esc(g?.name || '')}</b><small>${dayLabel(d.date)}${!withDel && d.note ? ' · ' + esc(d.note) : ''}</small></div>
<span class="a ${inn ? 'pos' : 'neg'}">${signed(d.amount)}</span>${withDel ? `<button class="del" data-del="${d.id}" aria-label="Delete">${svg(IC.x, 16, 2.4)}</button>` : ''}</div>`
  }
  const PRESETS = [
    ['Emergency fund', 500000, 2], ['Vacation', 300000, 3], ['New car', 1500000, 4], ['Home down payment', 4000000, 5],
    ['New laptop', 150000, 0], ['Wedding', 2500000, 6]
  ]
  function paintEmpty() {
    scroller.innerHTML = `<div class="empty stg">${jarSVG(0.08, JAR[0], 128)}<h3>Start your first jar</h3>
<p>Pick something you’re saving for. Each deposit fills the jar, and you’ll see exactly what to put away each month.</p>
<div class="presets">${PRESETS.map(([n, t, c], i) => `<button class="pre stg" style="animation-delay:${i * 50}ms" data-preset="${i}"><i style="background:${JAR[c].c}"></i><span>${n}<small>${money0(t)}</small></span></button>`).join('')}</div>
<button class="cta" data-act="new-goal" style="margin-bottom:10px">${svg(IC.plus, 20, 2.6)} Create a goal</button>
<button class="cta alt" data-act="example">Try an example</button></div>`
  }

  // ───────────────────────── sheets ─────────────────────────
  let sheetKind = null, sheetData = null
  function openSheet(kind, data) {
    sheetKind = kind; sheetData = data || {}
    paintSheet()
    layer.classList.add('on'); layer.setAttribute('aria-hidden', 'false')
    shBody.scrollTop = 0
  }
  function closeSheet() {
    layer.classList.remove('on'); layer.setAttribute('aria-hidden', 'true')
    sheet.style.transform = ''
    const k = sheetKind
    sheetKind = null
    if (k) later(() => { if (!sheetKind) { shHead.innerHTML = ''; shBody.innerHTML = '' } }, 360)
  }
  const headHTML = (title, dot) => `${dot ? `<span class="dot" style="background:${dot}"></span>` : ''}<h3>${esc(title)}</h3><button class="ib" data-act="close" aria-label="Close">${svg(IC.x, 20)}</button>`
  function paintSheet() {
    if (sheetKind === 'goal') paintGoalSheet()
    else if (sheetKind === 'money') paintMoneySheet()
    else if (sheetKind === 'edit') paintEditSheet()
    else if (sheetKind === 'settings') paintSettings()
  }
  function paintGoalSheet(opts = {}) {
    const g = goals.get(sheetData.id)
    if (!g) { closeSheet(); return }
    const P = paceOf(g), j = jarOf(g), pl = paceLine(g, P, true)
    shHead.innerHTML = headHTML(g.name, j.c)
    const list = depsOf(g.id)
    const byMonth = []
    for (const d of list) { const k = d.date.slice(0, 7); let m = byMonth[byMonth.length - 1]; if (!m || m.k !== k) byMonth.push(m = { k, items: [], sum: 0 }); m.items.push(d); m.sum += d.amount }
    const q = CUR === 'JPY' ? [100000, 500000, 1000000] : [2500, 5000, 10000]
    const needTile = g.deadline && P.status !== 'done' ? ['Needed / mo', money0(P.need)] : ['Avg / mo', P.avg ? money0(P.avg) : '—']
    const etaTile = P.status === 'done' ? ['Reached', P.when ? dayLabel(P.when) : '—'] : g.deadline ? ['Target date', MONY.format(parseDay(g.deadline))] : ['ETA', P.eta ? MONY.format(P.eta) : '—']
    shBody.innerHTML = `<div class="gview"><div class="jw">${jarSVG(opts.fromPct ?? P.pct, j, 164, { slosh: opts.slosh })}</div>
<div class="info"><div class="saved">${money(P.saved)}</div><div class="tgt">of ${money(g.target)} · <b style="color:${dark ? j.l : mix(j.c, '#000000', 0.18)}">${Math.round(P.pct * 100)}%</b></div><span class="chip ${pl.cls}">${pl.txt}</span>${g.sample ? '<div style="margin-top:8px"><span class="tag">EXAMPLE</span></div>' : ''}</div></div>
<div class="tiles"><div class="tile"><small>Left to go</small><b>${money0(P.left)}</b></div><div class="tile"><small>${needTile[0]}</small><b>${needTile[1]}</b></div><div class="tile"><small>${etaTile[0]}</small><b>${etaTile[1]}</b></div></div>
<div class="quick">${q.map((c) => `<button class="q" data-quick="${c}">+${money0(c)}</button>`).join('')}<button class="q more" data-act="money-goal">Other</button></div>
<div class="links"><button class="lk" data-act="withdraw">${svg(IC.minus, 16, 2.6)} Withdraw</button><button class="lk" data-act="edit-goal">${svg(IC.pen, 16)} Edit goal</button></div>
${byMonth.length ? byMonth.map((m) => `<div class="mh"><span>${MONLONG.format(parseDay(m.k + '-01'))}</span><span>${signed(m.sum)}</span></div>${m.items.map((d) => rowHTML(d, true)).join('')}`).join('') : '<div class="none">No deposits yet — tap an amount above to drop in the first coin.</div>'}`
    if (opts.fromPct != null) {
      const liq = shBody.querySelector('.liq')
      const dy = (BOT - TOP) * (1 - Math.max(0, Math.min(1, P.pct)))
      requestAnimationFrame(() => requestAnimationFrame(() => { if (liq.isConnected) liq.style.transform = `translateY(${dy.toFixed(2)}px)` }))
      later(() => { if (liq.isConnected && !liq.style.transform.includes(dy.toFixed(2))) liq.style.transform = `translateY(${dy.toFixed(2)}px)` }, 120)
    }
  }
  function coinDrop(pct) {
    if (reduced) return
    const jw = shBody.querySelector('.jw')
    if (!jw) return
    const c = document.createElement('i')
    c.className = 'coinfall'
    c.style.setProperty('--to', Math.round(40 + (1 - Math.min(1, pct)) * 100) + 'px')
    jw.appendChild(c)
    later(() => c.remove(), 800)
  }
  // Record a deposit (or withdrawal), fill the jar, celebrate milestones.
  function addDeposit(gid, amount, date, note) {
    const g = goals.get(gid)
    if (!g || !amount) return
    const before = paceOf(g).pct
    const d = { id: uid(), goal: gid, amount, date: date || todayISO(), note: (note || '').trim().slice(0, 80), at: Date.now() }
    deps.set(d.id, d); save('dep:' + d.id, d)
    const after = paceOf(g).pct
    paint()
    openSheet('goal', { id: gid })
    paintGoalSheet({ fromPct: before, slosh: true })
    if (amount > 0) coinDrop(before)
    const marks = [0.25, 0.5, 0.75, 1]
    const crossed = marks.filter((m) => before < m && after >= m).pop()
    const j = jarOf(g)
    if (crossed === 1) { later(() => confetti([j.c, j.l], true), 500); toast(`Goal reached: ${g.name}!`) }
    else if (crossed) { later(() => confetti([j.c, j.l], false), 500); toast(`${crossed === 0.5 ? 'Halfway' : Math.round(crossed * 100) + '%'} there — ${g.name}`) }
    else toast(`${amount > 0 ? 'Added' : 'Took out'} ${money(Math.abs(amount))}`, () => { deps.delete(d.id); drop('dep:' + d.id); paint(); if (sheetKind === 'goal') paintGoalSheet() })
  }
  function deleteDep(id) {
    const d = deps.get(id); if (!d) return
    deps.delete(id); drop('dep:' + id)
    paint(); if (sheetKind === 'goal') paintGoalSheet()
    toast(`Removed ${signed(d.amount)}`, () => { deps.set(d.id, d); save('dep:' + d.id, d); paint(); if (sheetKind === 'goal') paintGoalSheet() })
  }
  function deleteGoal(id) {
    const g = goals.get(id); if (!g) return
    const ds = depsOf(id)
    goals.delete(id); drop('goal:' + id)
    ds.forEach((d) => { deps.delete(d.id); drop('dep:' + d.id) })
    closeSheet(); stagger = true; paint()
    toast(`Deleted “${g.name}”`, () => { goals.set(g.id, g); save('goal:' + g.id, g); ds.forEach((d) => { deps.set(d.id, d); save('dep:' + d.id, d) }); stagger = true; paint() })
  }

  // money sheet: amount, goal, date, note
  function paintMoneySheet() {
    const s = sheetData
    const list = goalList()
    if (!s.goal || !goals.has(s.goal)) s.goal = (list.find((g) => !(g.target > 0 && savedOf(g.id) >= g.target)) || list[0])?.id
    if (s.mode !== 'out') s.mode = 'in'
    if (!s.date) s.date = todayISO()
    const g = goals.get(s.goal)
    shHead.innerHTML = headHTML(s.mode === 'out' ? 'Withdraw' : 'Add money')
    const adds = CUR === 'JPY' ? [100000, 500000, 1000000, 5000000] : [1000, 2500, 5000, 10000]
    shBody.innerHTML = `<div class="seg"><button data-mode="in" class="${s.mode === 'in' ? 'on' : ''}">Deposit</button><button data-mode="out" class="${s.mode === 'out' ? 'on' : ''}">Withdraw</button></div>
<div class="amt${s.mode === 'out' ? ' out' : ''}"><span>${esc(curSym())}</span><input class="amount" inputmode="decimal" enterkeyhint="done" placeholder="0" aria-label="Amount" value="${esc(s.amount || '')}"></div>
<div class="adds">${adds.map((c) => `<button data-add="${c}">+${money0(c)}</button>`).join('')}</div>
<label class="fl">Into</label><div class="pick">${list.map((x) => `<button class="gp${x.id === s.goal ? ' on' : ''}" style="--c:${jarOf(x).c}" data-pick="${x.id}"><i style="background:${jarOf(x).c}"></i>${esc(x.name)}</button>`).join('')}</div>
<div class="two"><div><label class="fl">Date</label><input class="in date" type="date" value="${s.date}" max="${todayISO()}"></div><div><label class="fl">Note</label><input class="in note" placeholder="Optional" maxlength="80" value="${esc(s.note || '')}"></div></div>
<button class="cta" data-act="save-money">${s.mode === 'out' ? 'Withdraw' : 'Add'}${g ? (s.mode === 'out' ? ' from ' : ' to ') + esc(g.name) : ''}</button>`
    sizeAmount()
    syncMoneyCta()
  }
  function sizeAmount() {
    const i = shBody.querySelector('.amount')
    if (i) i.style.width = `calc(${Math.max(1, i.value.length)}ch + 12px)`
  }
  function syncMoneyCta() {
    const b = shBody.querySelector('[data-act=save-money]')
    const c = parseCents(shBody.querySelector('.amount')?.value)
    if (b) b.disabled = !(c > 0) || !sheetData.goal
  }

  // goal editor
  function paintEditSheet() {
    const s = sheetData
    const g = s.id ? goals.get(s.id) : null
    if (s.name == null) Object.assign(s, g ? { name: g.name, target: centsInput(g.target), deadline: g.deadline || '', color: g.color } : { name: '', target: '', deadline: '', color: goals.size % JAR.length })
    shHead.innerHTML = headHTML(g ? 'Edit goal' : 'New goal', JAR[s.color].c)
    shBody.innerHTML = `${g ? '' : `<label class="fl">Quick start</label><div class="pick">${PRESETS.map(([n], i) => `<button class="gp" style="--c:${JAR[PRESETS[i][2]].c}" data-preset-fill="${i}"><i style="background:${JAR[PRESETS[i][2]].c}"></i>${n}</button>`).join('')}</div>`}
<label class="fl">What are you saving for?</label><input class="in gname" placeholder="e.g. Trip to Lisbon" maxlength="60" value="${esc(s.name)}" enterkeyhint="next">
<div class="two"><div><label class="fl">Target (${esc(curSym())})</label><input class="in gtarget" inputmode="decimal" placeholder="2,000" value="${esc(s.target)}"></div>
<div><label class="fl">By (optional)</label><input class="in gdate" type="date" min="${todayISO()}" value="${esc(s.deadline)}"></div></div>
<label class="fl">Jar color</label><div class="sw">${JAR.map((x, i) => `<button class="${i === s.color ? 'on' : ''}" data-color="${i}" style="background:${x.c};color:${x.c}" aria-label="${x.name}">${i === s.color ? svg(IC.check, 18, 3) : ''}</button>`).join('')}</div>
<button class="cta" data-act="save-goal">${g ? 'Save changes' : 'Create goal'}</button>
${g ? `<div class="links" style="justify-content:center;margin-top:10px"><button class="lk red" data-act="delete-goal">${svg(IC.trash, 16)} Delete goal and its deposits</button></div>` : ''}`
    syncGoalCta()
  }
  function syncGoalCta() {
    const b = shBody.querySelector('[data-act=save-goal]')
    if (b) b.disabled = !sheetData.name?.trim() || !(parseCents(sheetData.target) > 0)
  }
  function saveGoal() {
    const s = sheetData
    const target = parseCents(s.target)
    const name = (s.name || '').trim()
    if (!name || !(target > 0)) return
    const old = s.id ? goals.get(s.id) : null
    const g = { id: old?.id || uid(), name: name.slice(0, 60), target, color: s.color, deadline: s.deadline || null, createdAt: old?.createdAt || Date.now(), ...(old?.sample ? { sample: true } : {}) }
    goals.set(g.id, g); save('goal:' + g.id, g)
    stagger = !old; paint()
    openSheet('goal', { id: g.id })
    toast(old ? 'Goal updated' : `“${g.name}” is on the shelf`)
  }

  function paintSettings() {
    shHead.innerHTML = headHTML('Settings')
    shBody.innerHTML = `<label class="fl">Currency</label><div class="pick" style="flex-wrap:wrap;overflow:visible">${CURRENCIES.map((c) => `<button class="gp${c === CUR ? ' on' : ''}" style="--c:var(--ac);padding:0 14px" data-cur="${c}">${c}</button>`).join('')}</div>
<label class="fl">Example goals</label>${hasSamples() ? `<button class="cta alt" data-act="clear-ex">Clear example goals</button>` : `<button class="cta alt" data-act="example">Load example goals</button>`}
<p class="note" style="margin-top:14px">Your goals and deposits are saved in this widget and sync across your devices. Nothing is sent anywhere else — every number is worked out on your phone.</p>`
  }

  // ───────────────────────── events ─────────────────────────
  function onClick(e) {
    const t = e.target.closest('button,[data-act]')
    if (!t || !app.contains(t)) return
    const act = t.dataset.act
    if (!loaded && act !== 'retry') return
    if (t.dataset.goal) { openSheet('goal', { id: t.dataset.goal }); return }
    if (t.dataset.preset != null) { const [n, tg, c] = PRESETS[+t.dataset.preset]; openSheet('edit', { name: n, target: centsInput(tg), deadline: '', color: c }); return }
    if (t.dataset.presetFill != null) {
      const [n, tg, c] = PRESETS[+t.dataset.presetFill]
      Object.assign(sheetData, { name: n, target: centsInput(tg), color: c }); paintEditSheet(); return
    }
    if (t.dataset.quick) { addDeposit(sheetData.id, +t.dataset.quick); return }
    if (t.dataset.del) { deleteDep(t.dataset.del); return }
    if (t.dataset.mode) { readMoney(); sheetData.mode = t.dataset.mode; paintMoneySheet(); return }
    if (t.dataset.add) { readMoney(); sheetData.amount = centsInput((parseCents(sheetData.amount) || 0) + +t.dataset.add); paintMoneySheet(); return }
    if (t.dataset.pick) { readMoney(); sheetData.goal = t.dataset.pick; paintMoneySheet(); return }
    if (t.dataset.color != null) { readGoal(); sheetData.color = +t.dataset.color; paintEditSheet(); return }
    if (t.dataset.cur) { setCurrency(t.dataset.cur); ctx.setState({ currency: CUR }); paint(); paintSettings(); return }
    switch (act) {
      case 'close': closeSheet(); break
      case 'settings': openSheet('settings'); break
      case 'new-goal': openSheet('edit', {}); break
      case 'deposit': openSheet('money', {}); break
      case 'money-goal': openSheet('money', { goal: sheetData.id, back: true }); break
      case 'withdraw': openSheet('money', { goal: sheetData.id, mode: 'out', back: true }); break
      case 'edit-goal': openSheet('edit', { id: sheetData.id }); break
      case 'delete-goal': deleteGoal(sheetData.id); break
      case 'save-goal': readGoal(); saveGoal(); break
      case 'save-money': {
        readMoney()
        const c = parseCents(sheetData.amount)
        if (!(c > 0) || !sheetData.goal) return
        let amt = sheetData.mode === 'out' ? -c : c
        if (amt < 0) { const have = savedOf(sheetData.goal); if (have <= 0) { toast('This jar is empty'); return } amt = -Math.min(c, have) }
        addDeposit(sheetData.goal, amt, sheetData.date, sheetData.note)
        break
      }
      case 'clear-ex': if (sheetKind) closeSheet(); clearExamples(); break
      case 'example': if (sheetKind) closeSheet(); loadExamples().then(() => { stagger = true; paint() }); break
      case 'retry': boot(); break
    }
  }
  function readMoney() {
    if (sheetKind !== 'money') return
    sheetData.amount = shBody.querySelector('.amount')?.value ?? sheetData.amount
    sheetData.date = shBody.querySelector('.date')?.value || sheetData.date
    sheetData.note = shBody.querySelector('.note')?.value ?? sheetData.note
  }
  function readGoal() {
    if (sheetKind !== 'edit') return
    sheetData.name = shBody.querySelector('.gname')?.value ?? sheetData.name
    sheetData.target = shBody.querySelector('.gtarget')?.value ?? sheetData.target
    sheetData.deadline = shBody.querySelector('.gdate')?.value ?? sheetData.deadline
  }
  function onInput(e) {
    if (sheetKind === 'money') { if (e.target.classList.contains('amount')) { sheetData.amount = e.target.value; sizeAmount(); syncMoneyCta() } }
    else if (sheetKind === 'edit') { readGoal(); syncGoalCta() }
  }
  function onKey(e) {
    if (e.key === 'Enter' && e.target.matches?.('input')) {
      e.preventDefault()
      if (sheetKind === 'money') shBody.querySelector('[data-act=save-money]:not([disabled])')?.click()
      else if (sheetKind === 'edit') { if (e.target.classList.contains('gname')) shBody.querySelector('.gtarget')?.focus(); else shBody.querySelector('[data-act=save-goal]:not([disabled])')?.click() }
    }
  }
  app.addEventListener('click', onClick)
  app.addEventListener('input', onInput)
  app.addEventListener('keydown', onKey)

  // swipe down to dismiss (grabber + header only, so it never fights the sheet's own scroll)
  let drag = null
  const zone = (t) => t.closest?.('.grab,.sh') && !t.closest('button')
  function pd(e) { if (!sheetKind || !zone(e.target)) return; drag = { y: e.clientY, dy: 0, id: e.pointerId, t: performance.now() }; sheet.classList.add('drag'); try { sheet.setPointerCapture(e.pointerId) } catch {} }
  function pm(e) { if (!drag || e.pointerId !== drag.id) return; drag.dy = Math.max(0, e.clientY - drag.y); sheet.style.transform = `translateY(${drag.dy}px)` }
  function pu(e) {
    if (!drag || e.pointerId !== drag.id) return
    const fast = drag.dy / Math.max(1, performance.now() - drag.t) > 0.6
    sheet.classList.remove('drag')
    if (drag.dy > 110 || (fast && drag.dy > 30)) closeSheet(); else sheet.style.transform = ''
    drag = null
  }
  sheet.addEventListener('pointerdown', pd)
  sheet.addEventListener('pointermove', pm)
  sheet.addEventListener('pointerup', pu)
  sheet.addEventListener('pointercancel', pu)

  // ───────────────────────── load ─────────────────────────
  async function boot() {
    loaded = false
    app.classList.add('busy')
    try {
      const rows = await ctx.store.list()
      if (!alive) return
      goals.clear(); deps.clear()
      let seeded = false
      for (const r of rows || []) {
        const k = String(r.key || '')
        if (k === 'meta') { seeded = !!r.value?.seeded; continue }
        if (k.startsWith('goal:')) { const g = normGoal(r.value); if (g) goals.set(g.id, g) } else if (k.startsWith('dep:')) { const d = normDep(r.value); if (d) deps.set(d.id, d) }
      }
      for (const [id, d] of deps) if (!goals.has(d.goal)) deps.delete(id)
      if (!seeded) {
        if (!goals.size) await loadExamples()
        ctx.store.put('meta', { seeded: true }).catch(() => {})
      }
      loaded = true
      app.classList.remove('busy')
      stagger = true
      paint()
    } catch (e) {
      if (!alive) return
      dock.style.visibility = 'hidden'
      scroller.innerHTML = `<div class="err" role="alert">${jarSVG(0, JAR[0], 96)}<b>Couldn’t open your jars</b><p>${esc(e?.message || 'Storage is not reachable right now.')}</p><button data-act="retry">Retry</button></div>`
    }
  }

  const offPause = ctx.onPause?.(() => { flushTweens(); parts = []; if (fxc && fx) fxc.clearRect(0, 0, fx.width, fx.height); if (raf) cancelAnimationFrame(raf); raf = 0 })
  const offResume = ctx.onResume?.(() => { if (loaded) paint() })
  ctx.onCleanup(() => {
    alive = false
    if (raf) cancelAnimationFrame(raf); raf = 0
    timers.forEach((t) => clearTimeout(t)); timers.clear()
    clearTimeout(toastT)
    app.removeEventListener('click', onClick); app.removeEventListener('input', onInput); app.removeEventListener('keydown', onKey)
    sheet.removeEventListener('pointerdown', pd); sheet.removeEventListener('pointermove', pm); sheet.removeEventListener('pointerup', pu); sheet.removeEventListener('pointercancel', pu)
    try { offTheme?.() } catch {}
    try { offPause?.() } catch {}
    try { offResume?.() } catch {}
    root.classList.remove('sgl')
    root.style.background = ''
  })

  await boot()
}
