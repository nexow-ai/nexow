// nexow:mobile-ready
// Capitals Quiz — flags and capitals by continent, with a passport that collects a stamp for
// every country you get right. Country data: the open mledoze/countries dataset (the data
// REST Countries is built on) read through ctx.data.http from jsDelivr, GitHub raw as a
// fallback; flags from flagcdn through ctx.image. Rounds of 10, no timer, four modes,
// spaced repetition (missed and unseen countries come back first), a daily flag, an atlas
// to study from. Storage: ctx.store 'passport:<continent>' (per-country record), 'stats',
// 'daily', 'history' (last 30 rounds). ctx.state: UI prefs, a compact country snapshot
// (stale-while-revalidate) and the round in progress.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'cq'
  root.innerHTML = ''

  const NUM = new Intl.NumberFormat('en-US')
  const PCT = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 })
  const DATE = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  const SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const n = (v) => NUM.format(Math.round(v || 0))
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const ROUND = 10
  const SOURCES = [
    'https://cdn.jsdelivr.net/npm/world-countries@5/dist/countries.json',
    'https://raw.githubusercontent.com/mledoze/countries/master/countries.json'
  ]
  const flagUrl = (c, w = 640) => ctx.image(`https://flagcdn.com/w${w}/${String(c).toLowerCase()}.png`)
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.8 3.8 5.8 3.8 9s-1.2 6.2-3.8 9M12 3C9.4 5.8 8.2 8.8 8.2 12s1.2 6.2 3.8 9"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    plane: '<path d="M10.5 13.5L3 11l1.5-1.5 7.5 1L16.5 6a2 2 0 0 1 3 3L15 13.5l1 7.5-1.5 1.5-2.5-7.5-3 3V21l-1.5-1-1-2.5L4 16.5 3 15h3z"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/>',
    flame: '<path d="M12 22c4 0 7-2.7 7-6.8 0-3.4-2.2-5.6-3.8-7.6-.4 1.8-1.3 3-2.6 3.6.5-3.4-.8-6.6-3.6-9.2-.2 3.5-1.6 5.6-3.2 7.6C4.6 11.1 5 12.6 5 15.2 5 19.3 8 22 12 22z"/>',
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    swap: '<path d="M7 4L3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7"/>',
    shuffle: '<path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
    retry: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>'
  }
  const CONTS = [
    { id: 'world', name: 'World', hue: '#ff5b3a' },
    { id: 'eu', name: 'Europe', hue: '#4f7cff' },
    { id: 'as', name: 'Asia', hue: '#e5484d' },
    { id: 'af', name: 'Africa', hue: '#f2a516' },
    { id: 'na', name: 'North America', hue: '#1fae6a' },
    { id: 'sa', name: 'South America', hue: '#9b5cf6' },
    { id: 'oc', name: 'Oceania', hue: '#14b8c4' }
  ]
  const CONT = Object.fromEntries(CONTS.map((c) => [c.id, c]))
  const MODES = [
    { id: 'flag', name: 'Flags', sub: 'Flag → country', icon: IC.flag },
    { id: 'cap', name: 'Capitals', sub: 'Country → capital', icon: IC.pin },
    { id: 'rev', name: 'Reverse', sub: 'Capital → country', icon: IC.swap },
    { id: 'mix', name: 'Mixed', sub: 'All three', icon: IC.shuffle }
  ]
  const MODE = Object.fromEntries(MODES.map((m) => [m.id, m]))

  // ── Timers and one rAF loop (number tweens + confetti); idle when nothing moves ──
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const cancel = (t) => { if (t) { clearTimeout(t); timers.delete(t) } }
  const tweens = new Map()
  let confetti = null
  let raf = 0
  function loop(now) {
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    if (confetti) drawConfetti(now)
    raf = (tweens.size || confetti) && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && !ctx.paused) raf = requestAnimationFrame(loop) }
  function tween(key, from, to, apply, dur = 650) {
    if (reduced || ctx.paused || from === to) { tweens.delete(key); apply(to); return }
    tweens.set(key, { from, to, apply, dur, start: 0 }); kick()
  }
  function settle() { for (const t of tweens.values()) t.apply(t.to); tweens.clear(); stopConfetti(); if (raf) cancelAnimationFrame(raf); raf = 0 }

  // ── Styles ─────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.cq{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.cq *{overflow-wrap:normal}
#root.cq svg,#root.cq canvas{max-height:none!important;max-width:none!important}
#cq-app{--ac:#ff5b3a;--ac2:#ff8a3d;--gold:#e9c46a;--ok:#16a34a;--bad:#e5484d;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#cq-app.light{--page:color-mix(in srgb,var(--tbg) 84%,#f1e4cf);--card:color-mix(in srgb,var(--tbg) 94%,#fff7ea);--line:rgba(120,80,30,.07);--shadow:0 1px 2px rgba(90,55,20,.06),0 12px 28px -14px rgba(90,55,20,.28);--soft:rgba(110,70,25,.07);--soft2:rgba(110,70,25,.12)}
#cq-app.dark{--page:color-mix(in srgb,var(--tbg) 90%,#0d1f3f);--card:color-mix(in srgb,var(--tbg) 86%,#22385f);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(255,255,255,.06);--soft2:rgba(255,255,255,.1);--ok:#22c55e;--bad:#f2555a}
#cq-app .mut{color:color-mix(in srgb,var(--tx) 58%,transparent)}
#cq-app .mono{font-family:ui-monospace,"SF Mono",Menlo,monospace;letter-spacing:.08em;text-transform:uppercase}
#root.cq #cq-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;min-width:0;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,border-color .2s,box-shadow .2s;overflow-wrap:normal}
#cq-app button:active{transform:scale(.96)}
#cq-app button:disabled{opacity:.45}
#cq-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px 24px}
#cq-app .foot{flex:0 0 auto;padding:10px 16px max(16px,env(safe-area-inset-bottom));background:linear-gradient(to top,var(--page) 70%,color-mix(in srgb,var(--page) 0%,transparent))}
#cq-app .hd{display:flex;align-items:center;gap:12px;margin:2px 0 14px}
#cq-app .logo{width:42px;height:42px;flex:0 0 42px;border-radius:14px;display:grid;place-items:center;color:#fff;background:linear-gradient(140deg,var(--ac2),var(--ac));box-shadow:0 8px 18px -8px color-mix(in srgb,var(--ac) 80%,transparent)}
#cq-app .hd h1{margin:0;font-size:21px;font-weight:850;letter-spacing:-.025em;line-height:1.1}
#cq-app .hd p{margin:2px 0 0;font-size:13px}
#cq-app .hd .tt{flex:1;min-width:0}
#root.cq #cq-app .ib{width:44px;height:44px;min-height:44px;flex:0 0 44px;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#cq-app .pp{position:relative;overflow:hidden;border-radius:24px;padding:16px 18px 14px;color:#f5ecd9;margin-bottom:14px;
  background:radial-gradient(120% 90% at 100% 0%,rgba(255,138,61,.28),transparent 55%),repeating-radial-gradient(circle at 85% 120%,rgba(233,196,106,.09) 0 1px,transparent 1px 9px),linear-gradient(155deg,#1b3a6b,#0f2246 70%);box-shadow:0 18px 34px -18px rgba(15,34,70,.75)}
#cq-app.dark .pp{border:1px solid rgba(233,196,106,.18);box-shadow:none}
#cq-app .pp .row1{display:flex;align-items:center;justify-content:space-between;gap:10px}
#cq-app .pp .lbl{font-size:11px;font-weight:700;color:var(--gold)}
#cq-app .pp .who{font-size:12px;opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cq-app .pp .big{display:flex;align-items:baseline;gap:8px;margin:8px 0 2px;min-width:0}
#cq-app .pp .bigrow{display:flex;align-items:center;gap:10px}
#cq-app .pp .big b{font-size:46px;font-weight:900;letter-spacing:-.04em;line-height:1;color:#fff}
#cq-app .pp .big span{font-size:15px;opacity:.78}
#cq-app .pp .bar{height:8px;border-radius:4px;background:rgba(255,255,255,.12);overflow:hidden;margin:8px 0 12px}
#cq-app .pp .bar i{display:block;height:100%;width:0;border-radius:4px;background:linear-gradient(90deg,var(--gold),var(--ac2));transition:width .9s cubic-bezier(.2,.8,.2,1)}
#cq-app .pp .st{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#cq-app .pp .st div{background:rgba(255,255,255,.07);border-radius:13px;padding:8px 10px;min-width:0}
#cq-app .pp .st b{display:block;font-size:18px;font-weight:850;color:#fff;white-space:nowrap}
#cq-app .pp .st span{font-size:11px;opacity:.72;white-space:nowrap}
#cq-app .pp .spark{display:flex;align-items:flex-end;gap:4px;height:30px;margin-top:12px}
#cq-app .pp .spark i{flex:1;border-radius:3px 3px 1px 1px;background:rgba(233,196,106,.85);min-height:3px}
#cq-app .pp .spark i.lo{background:rgba(255,255,255,.28)}
#cq-app .pp .nofl{margin-top:12px;font-size:12.5px;opacity:.75}
#cq-app .pp .stamp{flex:0 0 66px;margin-left:auto;align-self:center;width:66px;height:66px;border-radius:50%;border:2.5px dashed rgba(233,196,106,.55);display:grid;place-items:center;transform:rotate(-14deg);color:rgba(233,196,106,.75);text-align:center;font-size:9.5px;font-weight:800;line-height:1.15}
#cq-app .card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:14px;margin-bottom:14px}
#cq-app h2{margin:0;font-size:15.5px;font-weight:800;letter-spacing:-.01em}
#cq-app .sh{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 2px 10px}
#cq-app .sh .mut{font-size:12.5px}
#root.cq #cq-app .lk{min-height:36px;padding:0 10px;border-radius:12px;font-size:13.5px;font-weight:700;color:var(--ac);display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
#cq-app .daily{display:grid;grid-template-columns:118px 1fr;gap:14px;align-items:center}
#cq-app .dflag{height:84px;display:flex;align-items:center;justify-content:center}
#root.cq #cq-app .dflag img{max-width:100%;max-height:80px;height:auto;width:auto;border-radius:6px;filter:drop-shadow(0 4px 8px rgba(0,0,0,.18))}
#cq-app .dq{font-size:14px;font-weight:700;margin-bottom:8px;line-height:1.25}
#cq-app .dopts{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:12px}
#root.cq #cq-app .dopt{min-height:44px;border-radius:13px;background:var(--soft);font-size:14px;font-weight:650;padding:6px 10px;line-height:1.15;text-align:center;border:1.5px solid transparent}
#root.cq #cq-app .dopt.ok{background:color-mix(in srgb,var(--ok) 16%,transparent);border-color:var(--ok);color:var(--ok)}
#root.cq #cq-app .dopt.bad{background:color-mix(in srgb,var(--bad) 12%,transparent);border-color:var(--bad);color:var(--bad)}
#cq-app .dres{font-size:13.5px;line-height:1.35}
#cq-app .dres b{font-size:17px;display:block;margin-bottom:2px}
#cq-app .pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:750;background:color-mix(in srgb,var(--ac) 13%,transparent);color:var(--ac);white-space:nowrap}
#cq-app .modes{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:16px}
#root.cq #cq-app .mode{display:flex;align-items:center;gap:9px;min-height:60px;padding:10px 10px 10px 11px;border-radius:18px;background:var(--card);border:1.5px solid var(--line);box-shadow:var(--shadow);text-align:left}
#cq-app .mode .mi{width:34px;height:34px;flex:0 0 34px;border-radius:11px;display:grid;place-items:center;background:var(--soft);color:color-mix(in srgb,var(--tx) 70%,transparent)}
#cq-app .mode .mt{flex:1;min-width:0}
#cq-app .mode b{display:block;font-size:15px;font-weight:800;white-space:nowrap}
#cq-app .mode .ms{display:block;font-size:12px;line-height:1.25;margin-top:1px}
#root.cq #cq-app .mode.on{border-color:var(--ac);background:color-mix(in srgb,var(--ac) 9%,var(--card))}
#cq-app .mode.on .mi{background:var(--ac);color:#fff}
#cq-app .conts{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#root.cq #cq-app .ct{position:relative;display:flex;align-items:center;gap:9px;min-height:64px;padding:10px 10px 10px 11px;border-radius:18px;background:var(--card);border:1.5px solid var(--line);box-shadow:var(--shadow);text-align:left;animation:cq-in .45s ease both;animation-delay:calc(var(--i) * 35ms)}
#root.cq #cq-app .ct.w{grid-column:1/-1}
#root.cq #cq-app .ct.on{border-color:var(--hue);background:color-mix(in srgb,var(--hue) 9%,var(--card))}
#cq-app .ct .ring{flex:0 0 36px;width:36px;height:36px}
#cq-app .ct b{display:block;font-size:14.5px;font-weight:800;line-height:1.15;padding-right:14px}
#cq-app .ct .tx{display:block;min-width:0;flex:1}
#cq-app .ct .tx>span{display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cq-app .ct .ok{position:absolute;right:9px;top:9px;width:20px;height:20px;border-radius:50%;background:var(--hue);color:#fff;display:none;place-items:center}
#cq-app .ct.on .ok{display:grid}
#root.cq #cq-app .go{width:100%;min-height:56px;border-radius:18px;color:#fff;font-size:17px;font-weight:800;display:flex;align-items:center;justify-content:center;gap:10px;white-space:nowrap;
  background:linear-gradient(135deg,var(--ac2),var(--ac));box-shadow:0 14px 26px -12px color-mix(in srgb,var(--ac) 85%,transparent)}
#root.cq #cq-app .go.sec{background:var(--card);color:var(--tx);border:1px solid var(--line);box-shadow:var(--shadow)}
#cq-app .gosub{text-align:center;font-size:12px;margin-top:7px}
#cq-app .src{font-size:11.5px;text-align:center;margin:18px 0 0;line-height:1.4}
#cq-app .sk{border-radius:16px;background:linear-gradient(90deg,var(--soft),var(--soft2),var(--soft));background-size:200% 100%;animation:cq-sh 1.3s linear infinite}
#cq-app .err{text-align:center;padding:26px 18px}
#cq-app .err b{display:block;font-size:17px;margin:10px 0 4px}
#cq-app .err p{margin:0 0 14px;font-size:14px;line-height:1.4}
#root.cq #cq-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 20px;border-radius:15px;font-size:15.5px;font-weight:750;white-space:nowrap;background:var(--soft2)}
#root.cq #cq-app .btn.pri{background:linear-gradient(135deg,var(--ac2),var(--ac));color:#fff}
/* quiz */
#cq-app .scroll.qv{display:flex;flex-direction:column}
#cq-app .scroll.qv{padding-bottom:12px}
#cq-app .qmain{flex:1 0 auto;display:flex;flex-direction:column;justify-content:center;padding-bottom:2dvh}
#cq-app .qtop{flex:0 0 auto;display:flex;align-items:center;gap:10px;margin-bottom:12px}
#cq-app .dots{flex:1;display:flex;gap:4px;min-width:0}
#cq-app .dots i{flex:1;height:6px;border-radius:3px;background:var(--soft2);transition:background .3s}
#cq-app .dots i.ok{background:var(--ok)}#cq-app .dots i.bad{background:var(--bad)}#cq-app .dots i.cur{background:var(--ac)}
#cq-app .streak{display:flex;align-items:center;gap:4px;font-weight:850;font-size:15px;color:var(--ac);min-width:44px;justify-content:flex-end;white-space:nowrap}
#cq-app .streak.z{color:color-mix(in srgb,var(--tx) 35%,transparent)}
#cq-app .streak.pop{animation:cq-pop .4s ease}
#cq-app .pass{position:relative;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:24px;overflow:hidden;margin-bottom:14px}
#cq-app .pass .strip{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 16px;font-size:10.5px;font-weight:700;color:#fff;background:linear-gradient(135deg,#1b3a6b,#0f2246)}
#cq-app .pass .strip span{white-space:nowrap}
#cq-app .pass .strip .cc{color:var(--gold)}
#cq-app .pass .body{padding:16px 16px 18px;text-align:center}
#cq-app .pass .tear{position:relative;height:0;border-top:2px dashed var(--soft2);margin:0 16px}
#cq-app .pass .tear:before,#cq-app .pass .tear:after{content:"";position:absolute;top:-10px;width:18px;height:18px;border-radius:50%;background:var(--page)}
#cq-app .pass .tear:before{left:-26px}#cq-app .pass .tear:after{right:-26px}
#cq-app .qk{font-size:13px;font-weight:700;margin-bottom:10px}
#cq-app .qflag{height:clamp(112px,21dvh,190px);display:flex;align-items:center;justify-content:center}
#root.cq #cq-app .qflag img{max-width:92%;max-height:clamp(104px,19.5dvh,176px);height:auto;width:auto;border-radius:8px;filter:drop-shadow(0 8px 16px rgba(0,0,0,.2));animation:cq-flag .45s cubic-bezier(.2,.9,.3,1.15) both}
#cq-app .qflag .fb{font-size:96px;line-height:1}
#cq-app .qname{font-size:clamp(26px,8vw,34px);font-weight:900;letter-spacing:-.03em;line-height:1.08;margin:6px 0 4px;animation:cq-in .35s ease both}
#cq-app .qmini{display:inline-flex;align-items:center;gap:8px;font-size:13px}
#root.cq #cq-app .qmini img{width:30px;height:auto;border-radius:3px;box-shadow:0 0 0 1px var(--line)}
#cq-app .qcap{display:inline-flex;align-items:center;gap:8px;font-size:clamp(26px,8vw,34px);font-weight:900;letter-spacing:-.03em;margin:8px 0;animation:cq-in .35s ease both}
#cq-app .qcap svg{color:var(--ac);flex:0 0 auto}
#cq-app .opts{display:flex;flex-direction:column;gap:8px}
#root.cq #cq-app .opt{display:flex;align-items:center;gap:12px;min-height:58px;width:100%;padding:8px 14px 8px 8px;border-radius:17px;background:var(--card);border:1.5px solid var(--line);box-shadow:var(--shadow);text-align:left;font-size:16.5px;font-weight:700;line-height:1.2;animation:cq-in .35s ease both;animation-delay:calc(var(--i) * 45ms)}
#cq-app .opt .k{width:34px;height:34px;flex:0 0 34px;border-radius:11px;display:grid;place-items:center;font-size:13px;font-weight:850;background:var(--soft);color:color-mix(in srgb,var(--tx) 60%,transparent);transition:background .2s,color .2s}
#root.cq #cq-app .opt .of{width:40px;height:28px;object-fit:cover;border-radius:5px;flex:0 0 40px;box-shadow:0 0 0 1px var(--line)}
#cq-app .opt .ol{flex:1;min-width:0}
#root.cq #cq-app .opt.ok{border-color:var(--ok);background:color-mix(in srgb,var(--ok) 13%,var(--card));animation:cq-bounce .45s ease}
#cq-app .opt.ok .k{background:var(--ok);color:#fff}
#root.cq #cq-app .opt.bad{border-color:var(--bad);background:color-mix(in srgb,var(--bad) 11%,var(--card));animation:cq-shake .38s ease}
#cq-app .opt.bad .k{background:var(--bad);color:#fff}
#root.cq #cq-app .opt.dim{opacity:.5}
@media (max-height:720px){#root.cq #cq-app .opt{min-height:50px}#cq-app .pass .body{padding:12px 14px 14px}}
#cq-app .fact{min-height:38px;text-align:center;font-size:13.5px;margin:12px 4px 0;line-height:1.35}
#cq-app .fact b{color:var(--tx)}
#cq-app .nextbar{position:relative;overflow:hidden}
#cq-app .nextbar .fill{position:absolute;left:0;top:0;bottom:0;width:0;background:rgba(255,255,255,.22)}
#cq-app .nextbar .fill.run{animation:cq-fill var(--d) linear forwards}
#root.cq #cq-app .opt.st{position:relative;padding-right:70px}
#cq-app .ostamp{position:absolute;right:10px;top:50%;width:52px;height:52px;margin-top:-26px;border-radius:50%;border:2.5px solid var(--ok);color:var(--ok);display:grid;place-items:center;font-size:8.5px;font-weight:900;letter-spacing:.06em;line-height:1.15;text-align:center;pointer-events:none;animation:cq-stamp .5s cubic-bezier(.2,.9,.3,1.3) .12s both}
/* result */
#cq-app .res{text-align:center;padding:6px 0 4px}
#cq-app .res .lbl{font-size:11px;font-weight:700;color:var(--ac)}
#cq-app .res h3{margin:6px 0 2px;font-size:25px;font-weight:900;letter-spacing:-.025em}
#cq-app .score{font-size:64px;font-weight:950;letter-spacing:-.05em;line-height:1;margin:10px 0 4px;background:linear-gradient(135deg,var(--ac2),var(--ac));-webkit-background-clip:text;background-clip:text;color:transparent}
#cq-app .score small{font-size:28px;opacity:.6}
#cq-app .pill.gold{color:#9a6512;background:rgba(233,196,106,.24)}
#cq-app.dark .pill.gold{color:var(--gold);background:rgba(233,196,106,.14)}
#cq-app .chips{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;margin:10px 0 4px}
#cq-app .card.g10{padding:12px 10px}
#cq-app .grid10{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px}
#cq-app .g1{position:relative;border-radius:14px;background:var(--soft);padding:8px 2px 6px;text-align:center;min-width:0;animation:cq-in .4s ease both;animation-delay:calc(var(--i) * 50ms)}
#root.cq #cq-app .g1 img{width:100%;max-width:46px;height:auto;aspect-ratio:3/2;object-fit:cover;border-radius:4px;box-shadow:0 0 0 1px var(--line)}
#cq-app .g1 span{display:block;font-size:10px;font-weight:650;letter-spacing:-.01em;margin-top:4px;padding:0 2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cq-app .g1 i{position:absolute;top:-5px;right:-4px;width:19px;height:19px;border-radius:50%;display:grid;place-items:center;color:#fff;font-style:normal;font-size:11px;font-weight:900}
#cq-app .g1 i.ok{background:var(--ok)}#cq-app .g1 i.bad{background:var(--bad)}
#cq-app .g1.nw{box-shadow:inset 0 0 0 1.5px var(--gold)}
#cq-app .mis{display:flex;flex-direction:column;gap:2px}
#cq-app .mr{display:flex;align-items:center;gap:12px;min-height:50px;padding:6px 4px;border-top:1px solid var(--line)}
#cq-app .mr:first-child{border-top:0}
#root.cq #cq-app .mr img{width:42px;height:28px;object-fit:cover;border-radius:5px;flex:0 0 42px;box-shadow:0 0 0 1px var(--line)}
#cq-app .mr .t{flex:1;min-width:0;font-size:14px;line-height:1.3}
#cq-app .mr .t b{display:block;font-size:15px}
#cq-app .acts{display:flex;flex-direction:column;gap:8px;margin-top:4px}
/* sheets */
#cq-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#cq-app .scrim{position:absolute;inset:0;background:rgba(5,12,28,.45);opacity:0;transition:opacity .28s}
#root.cq #cq-app .sheet{max-width:none!important;max-height:90%!important;width:100%}
#cq-app .sheet{position:relative;display:flex;flex-direction:column;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1)}
#cq-app.light .sheet{background:color-mix(in srgb,var(--tbg) 96%,#fff7ea)}
#cq-app .layer.open .scrim{opacity:1}#cq-app .layer.open .sheet{transform:translateY(0)}
#cq-app .sheet.drag{transition:none}
#cq-app .grab{display:flex;justify-content:center;padding:8px 0 6px;touch-action:none;flex:0 0 auto}
#cq-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#cq-app .shd{display:flex;align-items:center;gap:10px;padding:2px 16px 10px;flex:0 0 auto;touch-action:none}
#cq-app .shd h3{flex:1;margin:0;font-size:20px;font-weight:850;letter-spacing:-.02em}
#cq-app .sbody{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 16px max(18px,env(safe-area-inset-bottom))}
#cq-app .seg{display:flex;gap:4px;padding:4px;border-radius:14px;background:var(--soft);margin-bottom:10px}
#root.cq #cq-app .seg button{flex:1;min-height:36px;border-radius:10px;font-size:13.5px;font-weight:700;white-space:nowrap}
#root.cq #cq-app .seg button.on{background:var(--card);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#cq-app .ar{display:flex;align-items:center;gap:12px;min-height:52px;padding:6px 2px;border-top:1px solid var(--line)}
#cq-app .ar:first-child{border-top:0}
#root.cq #cq-app .ar img{width:44px;height:30px;object-fit:cover;border-radius:5px;flex:0 0 44px;box-shadow:0 0 0 1px var(--line);background:var(--soft)}
#cq-app .ar .t{flex:1;min-width:0}
#cq-app .ar b{display:block;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cq-app .ar span{display:block;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cq-app .sb{flex:0 0 auto;font-size:10px;font-weight:850;padding:4px 7px;border-radius:7px;letter-spacing:.04em;white-space:nowrap}
#cq-app .sb.s{color:var(--ok);background:color-mix(in srgb,var(--ok) 13%,transparent)}
#cq-app .sb.m{color:var(--bad);background:color-mix(in srgb,var(--bad) 12%,transparent)}
#cq-app .sb.u{color:color-mix(in srgb,var(--tx) 50%,transparent);background:var(--soft)}
#cq-app .setr{display:flex;align-items:center;gap:12px;min-height:60px;border-top:1px solid var(--line)}
#cq-app .setr:first-child{border-top:0}
#cq-app .setr .t{flex:1;min-width:0;font-size:15px;font-weight:650}
#cq-app .setr .t span{display:block;font-size:12.5px;font-weight:500;margin-top:2px}
#root.cq #cq-app .tg{width:52px;height:32px;min-height:32px;flex:0 0 52px;border-radius:16px;background:var(--soft2);position:relative}
#cq-app .tg:after{content:"";position:absolute;left:3px;top:3px;width:26px;height:26px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .22s}
#root.cq #cq-app .tg.on{background:var(--ac)}
#cq-app .tg.on:after{transform:translateX(20px)}
#root.cq #cq-app .danger{color:var(--bad);font-weight:750;font-size:15px;min-height:44px;padding:0 6px}
#cq-app .toast{position:absolute;left:16px;right:16px;bottom:calc(118px + env(safe-area-inset-bottom));z-index:30;padding:12px 14px;border-radius:14px;background:#0f2246;color:#f5ecd9;font-size:14px;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.25);animation:cq-in .3s ease both}
#cq-app .confetti{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
#cq-app .fadein{animation:cq-fade .3s ease both}
@keyframes cq-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes cq-fade{from{opacity:0}to{opacity:1}}
@keyframes cq-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes cq-flag{from{opacity:0;transform:scale(.86) rotate(-2deg)}to{opacity:1;transform:none}}
@keyframes cq-bounce{0%{transform:scale(1)}40%{transform:scale(1.04)}70%{transform:scale(.985)}100%{transform:scale(1)}}
@keyframes cq-shake{20%,60%{transform:translateX(-6px)}40%,80%{transform:translateX(6px)}}
@keyframes cq-pop{50%{transform:scale(1.3)}}
@keyframes cq-fill{to{width:100%}}
@keyframes cq-stamp{0%{opacity:0;transform:rotate(-16deg) scale(1.8)}60%{opacity:.95;transform:rotate(-16deg) scale(.92)}100%{opacity:.9;transform:rotate(-16deg) scale(1)}}
@media (prefers-reduced-motion:reduce){#cq-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'cq-app'
  root.append(style, app)
  function applyTheme() {
    const c = ctx.theme?.colors || {}
    const dark = !!ctx.theme?.dark
    app.className = dark ? 'dark' : 'light'
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()
  const offTheme = ctx.onThemeChange?.(() => { applyTheme(); if (view === 'home') paintRings() })

  // Shell: header + skeleton, painted before any await
  app.innerHTML = `<div class="scroll" data-r="scroll"></div><div class="foot" data-r="foot"></div>`
  const el = { scroll: app.querySelector('[data-r=scroll]'), foot: app.querySelector('[data-r=foot]') }
  function paintSkeleton() {
    el.scroll.innerHTML = headerHtml() + `<div class="sk" style="height:196px;border-radius:24px;margin-bottom:14px"></div>
      <div class="sk" style="height:150px;border-radius:22px;margin-bottom:14px"></div>
      <div class="modes">${'<div class="sk" style="height:60px;border-radius:18px"></div>'.repeat(4)}</div>
      <div class="conts">${'<div class="sk" style="height:64px;border-radius:18px"></div>'.repeat(6)}</div>`
    el.foot.innerHTML = `<div class="sk" style="height:56px;border-radius:18px"></div>`
  }
  paintSkeleton()

  // ── Data & progress ────────────────────────────────────────────────────────
  const S = ctx.state || {}
  let prefs = { mode: MODE[S.mode] ? S.mode : 'flag', cont: CONT[S.cont] ? S.cont : 'world', terr: !!S.terr }
  let rows = [] // { c, n, cap, caps, ct, sub, ind }
  let byCode = new Map()
  const prog = {} // cont -> { code: [ok, miss, last] }
  for (const c of CONTS) if (c.id !== 'world') prog[c.id] = {}
  let stats = { rounds: 0, perfect: 0, bestStreak: 0, answered: 0, correct: 0 }
  let daily = { ymd: '', code: '', pick: '', days: 0, last: '' }
  let history = []
  let storeOk = true
  let view = 'home'
  let round = null
  let loadErr = ''
  let fromSnap = false
  let sheet = null

  function parseCountries(raw) {
    if (!Array.isArray(raw)) return []
    const out = []
    for (const x of raw) {
      const cap = Array.isArray(x?.capital) ? x.capital.filter(Boolean) : []
      const c = String(x?.cca2 || '').toUpperCase()
      const name = x?.name?.common
      if (!cap.length || !/^[A-Z]{2}$/.test(c) || !name) continue
      const ct = contOf(x.region, x.subregion)
      if (!ct) continue
      out.push({ c, n: String(name), cap: String(cap[0]), caps: cap.slice(1).map(String), ct, sub: String(x.subregion || x.region || ''), ind: x.independent === true || (x.independent == null && x.unMember === true) })
    }
    return out.sort((a, b) => a.n.localeCompare(b.n, 'en'))
  }
  function contOf(region, sub) {
    if (region === 'Europe') return 'eu'
    if (region === 'Asia') return 'as'
    if (region === 'Africa') return 'af'
    if (region === 'Oceania') return 'oc'
    if (region === 'Americas') return sub === 'South America' ? 'sa' : 'na'
    return null
  }
  const packRows = (rs) => rs.map((r) => [r.c, r.n, r.cap, r.ct, r.sub, r.ind ? 1 : 0, r.caps.join('|')])
  const unpackRows = (a) => (Array.isArray(a) ? a : []).filter((r) => Array.isArray(r) && r.length >= 6).map((r) => ({ c: r[0], n: r[1], cap: r[2], ct: r[3], sub: r[4], ind: !!r[5], caps: r[6] ? String(r[6]).split('|') : [] })).filter((r) => CONT[r.ct])
  function setRows(rs) { rows = rs; byCode = new Map(rs.map((r) => [r.c, r])) }

  if (S.cc?.rows?.length) { setRows(unpackRows(S.cc.rows)); fromSnap = rows.length > 100 }

  async function fetchCountries() {
    let last = ''
    for (const url of SOURCES) {
      try {
        const res = await ctx.data.http({ url, cacheSeconds: 86400, timeoutMs: 20000 })
        if (res?.status === 200) {
          let data = res.data
          if (!data && res.text) { try { data = JSON.parse(res.text) } catch {} }
          const rs = parseCountries(data)
          if (rs.length > 150) return rs
          last = 'The country list came back empty.'
        } else last = `The country server answered ${res?.status || 'nothing'}.`
      } catch (e) { last = e?.message || 'Network request failed.' }
    }
    throw new Error(last || 'Could not reach the country data.')
  }

  async function loadStore() {
    try {
      const items = await ctx.store.list()
      for (const it of items || []) {
        const k = it?.key || ''; const v = it?.value
        if (k.startsWith('passport:')) { const id = k.slice(9); if (prog[id] && v && typeof v.s === 'object') prog[id] = { ...v.s } }
        else if (k === 'stats' && v) stats = { ...stats, ...v }
        else if (k === 'daily' && v) daily = { ...daily, ...v }
        else if (k === 'history' && Array.isArray(v?.list)) history = v.list.slice(-30)
      }
    } catch { storeOk = false }
  }

  // Debounced, per-key writes (cold: a few per round at most)
  const dirty = new Set()
  let flushT = 0
  function markDirty(key) { dirty.add(key); if (!flushT) flushT = later(flush, 1500) }
  function flush() {
    cancel(flushT); flushT = 0
    for (const key of [...dirty]) {
      dirty.delete(key)
      let v
      if (key.startsWith('passport:')) v = { v: 1, s: prog[key.slice(9)] || {} }
      else if (key === 'stats') v = stats
      else if (key === 'daily') v = daily
      else if (key === 'history') v = { list: history.slice(-30) }
      else continue
      Promise.resolve().then(() => ctx.store.put(key, v)).catch(() => { if (alive) toast('Progress couldn’t be saved — check your connection.') })
    }
  }

  const rec = (c) => { const r = byCode.get(c); return r ? prog[r.ct]?.[c] : null }
  const stamped = (c) => (rec(c)?.[0] || 0) > 0
  const eligible = (r) => prefs.terr || r.ind
  const poolOf = (cont) => rows.filter((r) => eligible(r) && (cont === 'world' || r.ct === cont))
  function countFor(cont) { const p = poolOf(cont); return { total: p.length, done: p.filter((r) => stamped(r.c)).length } }

  // ── Rendering: home ────────────────────────────────────────────────────────
  function headerHtml() {
    return `<div class="hd"><div class="logo">${svg(IC.globe, 24, 2)}</div><div class="tt"><h1>Capitals Quiz</h1><p class="mut" data-r="hsub">Flags &amp; capitals, one continent at a time</p></div>
      <button class="ib" data-act="settings" aria-label="Settings">${svg(IC.gear, 20)}</button></div>`
  }
  let shownStamps = 0
  function paintHome() {
    view = 'home'
    el.scroll.classList.remove('qv')
    settleTimersForQuiz()
    if (!rows.length) { paintLoadState(); return }
    const all = countFor('world')
    const acc = stats.answered ? stats.correct / stats.answered : 0
    const hist = history.slice(-14)
    const who = ctx.user?.name || ctx.user?.username || 'Traveler'
    el.scroll.innerHTML = headerHtml() + `
      <section class="pp" aria-label="Your passport">
        <div class="row1"><span class="lbl mono">Passport · ${esc(prefs.terr ? 'World + territories' : 'World')}</span><span class="who">${esc(who)}</span></div>
        <div class="bigrow"><div class="big"><b data-r="stamps">${n(shownStamps)}</b><span>of ${n(all.total)} countries</span></div>
        <div class="stamp mono">${all.done >= all.total && all.total ? 'World<br>complete' : 'Stamps<br>collected'}</div></div>
        <div class="bar"><i data-r="bar"></i></div>
        <div class="st"><div><b>${n(stats.rounds)}</b><span>Flights</span></div><div><b>${n(stats.bestStreak)}</b><span>Best streak</span></div><div><b>${stats.answered ? PCT.format(acc) : '—'}</b><span>Accuracy</span></div></div>
        ${hist.length ? `<div class="spark" aria-label="Last rounds">${hist.map((h) => `<i class="${h.s / (h.n || ROUND) < 0.6 ? 'lo' : ''}" style="height:${Math.max(10, Math.round((h.s / (h.n || ROUND)) * 100))}%"></i>`).join('')}${'<i class="lo" style="height:10%;opacity:.35"></i>'.repeat(Math.max(0, 14 - hist.length))}</div>` : `<div class="nofl">No flights yet — a round is 10 questions and takes about a minute.</div>`}
      </section>
      <section class="card" data-r="daily"></section>
      <div class="sh"><h2>Mode</h2><span class="mut">No timer · learn as you go</span></div>
      <div class="modes">${MODES.map((m) => `<button class="mode${m.id === prefs.mode ? ' on' : ''}" data-mode="${m.id}" aria-pressed="${m.id === prefs.mode}"><span class="mi">${svg(m.icon, 18)}</span><span class="mt"><b>${m.name}</b><span class="mut ms">${m.sub}</span></span></button>`).join('')}</div>
      <div class="sh"><h2>Destination</h2><button class="lk" data-act="atlas">${svg(IC.book, 16)}Atlas</button></div>
      <div class="conts">${CONTS.map((c, i) => { const k = countFor(c.id); return `<button class="ct${c.id === 'world' ? ' w' : ''}${c.id === prefs.cont ? ' on' : ''}" style="--hue:${c.hue};--i:${i}" data-cont="${c.id}" aria-pressed="${c.id === prefs.cont}">
        <svg class="ring" viewBox="0 0 40 40" data-ring="${c.id}" data-p="${k.total ? k.done / k.total : 0}"></svg>
        <span class="tx"><b>${c.name}</b><span class="mut">${n(k.done)}/${n(k.total)} stamped</span></span><span class="ok">${svg(IC.check, 13, 3)}</span></button>` }).join('')}</div>
      <p class="src mut">${fromSnap && loadErr ? 'Offline — using the last country list you loaded. ' : ''}Country data: mledoze/countries (the REST Countries dataset) · Flags: flagcdn.com</p>`
    paintDaily()
    paintRings()
    paintFoot()
    el.hsub = el.scroll.querySelector('[data-r=hsub]')
    el.hsub.textContent = all.done ? `${n(all.done)} stamps · ${PCT.format(all.total ? all.done / all.total : 0)} of the world` : 'Flags & capitals, one continent at a time'
    const st = el.scroll.querySelector('[data-r=stamps]'); const bar = el.scroll.querySelector('[data-r=bar]')
    tween('stamps', shownStamps, all.done, (v) => { st.textContent = n(v) }, 900)
    shownStamps = all.done
    if (bar) { void bar.offsetWidth; bar.style.width = (all.total ? Math.max(1.5, (all.done / all.total) * 100) : 0) + '%' }
  }
  function paintRings() {
    el.scroll.querySelectorAll('[data-ring]').forEach((s) => {
      const c = CONT[s.dataset.ring]; const p = Number(s.dataset.p) || 0
      const R = 16; const L = 2 * Math.PI * R
      s.innerHTML = `<circle cx="20" cy="20" r="${R}" fill="none" stroke="${c.hue}" stroke-opacity=".16" stroke-width="5"/>
        ${p > 0 ? `<circle cx="20" cy="20" r="${R}" fill="none" stroke="${c.hue}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${Math.max(1, L * p).toFixed(1)} ${L.toFixed(1)}" transform="rotate(-90 20 20)"/>` : ''}
        <text x="20" y="24" text-anchor="middle" font-size="11" font-weight="800" fill="currentColor">${Math.round(p * 100)}</text>`
    })
  }
  function paintFoot() {
    const c = CONT[prefs.cont]; const m = MODE[prefs.mode]
    const pool = poolOf(prefs.cont).length
    const first = !stats.rounds
    el.foot.innerHTML = `<button class="go" data-act="start" ${pool < 4 ? 'disabled' : ''}>${svg(IC.plane, 21, 2)}${first ? 'Try a quick round' : 'Take off'} · ${esc(c.id === 'world' ? 'World' : c.name)}</button>
      <div class="gosub mut">${ROUND} questions · ${esc(m.name)} (${esc(m.sub)})</div>`
  }

  // Daily flag: the same country for everyone on a given day
  const ymdOf = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }
  function dailyQuestion() {
    const ymd = ymdOf()
    const pool = rows.filter((r) => r.ind).sort((a, b) => (a.c < b.c ? -1 : 1))
    if (pool.length < 4) return null
    const h = hash('cq-' + ymd)
    const ans = pool[h % pool.length]
    const opts = distract(ans, 'flag', pool, mulberry(h))
    return { ymd, ans, opts }
  }
  function paintDaily() {
    const box = el.scroll.querySelector('[data-r=daily]'); if (!box) return
    const dq = dailyQuestion(); if (!dq) { box.remove(); return }
    const done = daily.ymd === dq.ymd && daily.pick
    const yd = new Date(); yd.setDate(yd.getDate() - 1)
    const streakDays = daily.last === dq.ymd || daily.last === ymdOf(yd) ? daily.days || 0 : 0
    const ok = done && daily.pick === dq.ans.c
    const head = `<div class="sh" style="margin:0 0 10px"><h2>Flag of the day</h2>${streakDays ? `<span class="pill">${svg(IC.flame, 13, 2.2)}${n(streakDays)}-day streak</span>` : '<span class="mut" style="font-size:12.5px">New flag daily</span>'}</div>`
    if (!done) {
      box.innerHTML = head + `<div class="daily"><div class="dflag" data-code="${dq.ans.c}"><img src="${flagUrl(dq.ans.c, 320)}" alt="Mystery flag" decoding="async"></div>
        <div><div class="dq">Whose flag is this?</div><div class="mut" style="font-size:12.5px;line-height:1.35">${esc(DATE.format(new Date()))}<br>One guess, no retakes</div></div></div>
        <div class="dopts">${dq.opts.map((o) => `<button class="dopt" data-daily="${o.c}">${esc(o.n)}</button>`).join('')}</div>`
    } else {
      const picked = byCode.get(daily.pick)
      box.innerHTML = head + `<div class="daily fadein"><div class="dflag" data-code="${dq.ans.c}"><img src="${flagUrl(dq.ans.c, 320)}" alt="Flag of ${esc(dq.ans.n)}" decoding="async"></div>
        <div class="dres"><b style="color:var(--${ok ? 'ok' : 'bad'})">${ok ? 'Nailed it!' : 'Not quite'}</b>${ok ? '' : `You picked ${esc(picked?.n || '—')}. `}It’s <strong>${esc(dq.ans.n)}</strong> — capital ${esc(dq.ans.cap)}, ${esc(dq.ans.sub)}.<div class="mut" style="margin-top:4px;font-size:12px">A new flag tomorrow.</div></div></div>`
    }
    box.querySelectorAll('img').forEach(imgFallback)
  }
  function answerDaily(code) {
    const dq = dailyQuestion(); if (!dq || (daily.ymd === dq.ymd && daily.pick)) return
    const ok = code === dq.ans.c
    const y = new Date(); y.setDate(y.getDate() - 1)
    const days = daily.last === ymdOf(y) ? (daily.days || 0) + 1 : 1
    daily = { ymd: dq.ymd, code: dq.ans.c, pick: code, days, last: dq.ymd }
    markDirty('daily')
    scoreCountry(dq.ans.c, ok)
    const box = el.scroll.querySelector('[data-r=daily]')
    box?.querySelectorAll('[data-daily]').forEach((b) => { b.disabled = true; if (b.dataset.daily === dq.ans.c) b.classList.add('ok'); else if (b.dataset.daily === code) b.classList.add('bad') })
    later(() => { if (view !== 'home') return; paintDaily(); const all = countFor('world'); const st = el.scroll.querySelector('[data-r=stamps]'); if (st) { tween('stamps', shownStamps, all.done, (v) => { st.textContent = n(v) }, 700); shownStamps = all.done } if (ok) burst(0.35) }, 900)
  }

  function paintLoadState() {
    if (loadErr) {
      el.scroll.innerHTML = headerHtml() + `<div class="card err fadein"><div class="logo" style="margin:0 auto">${svg(IC.globe, 24)}</div><b>Couldn’t load the countries</b><p class="mut">${esc(loadErr)}</p><button class="btn pri" data-act="retry">${svg(IC.retry, 18)}Retry</button></div>`
      el.foot.innerHTML = ''
    }
  }
  function imgFallback(img) {
    img.addEventListener('error', () => {
      const c = img.closest('[data-code]')?.dataset.code || ''
      const span = document.createElement('span'); span.className = img.className + ' fb'
      span.textContent = c ? String.fromCodePoint(...[...c].map((ch) => 127397 + ch.charCodeAt(0))) : '?'
      span.style.cssText = 'display:grid;place-items:center;font-size:' + (img.closest('.qflag') ? '96px' : '22px')
      img.replaceWith(span)
    }, { once: true })
  }

  // ── Question building ──────────────────────────────────────────────────────
  function mulberry(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
  function shuffle(a, rnd = Math.random) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }
  function weightOf(r) {
    const p = rec(r.c); if (!p) return 3
    const [ok, miss, last] = p
    const ageDays = (Date.now() - (last || 0)) / 864e5
    if (miss > ok) return 4.5
    if (ok >= 3 && miss === 0) return ageDays > 7 ? 1 : 0.35
    return 1.6 + Math.min(1.5, ageDays / 5)
  }
  function pickWeighted(pool, k) {
    const items = pool.map((r) => ({ r, w: weightOf(r) })); const out = []
    while (out.length < k && items.length) {
      let tot = 0; for (const it of items) tot += it.w
      let x = Math.random() * tot; let i = 0
      for (; i < items.length - 1; i++) { x -= items[i].w; if (x <= 0) break }
      out.push(items[i].r); items.splice(i, 1)
    }
    return out
  }
  const fold = (x) => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\b(city|town|the)\b/g, '').replace(/[^a-z]/g, '')
  // "Vatican City is the capital of Vatican City" teaches nothing: such questions become flag questions
  const giveaway = (r) => { const a = fold(r.n); const b = fold(r.cap); return !!a && !!b && (a === b || (b.length >= 5 && a.includes(b)) || (a.length >= 5 && b.includes(a))) }
  const SHORT_NAMES = { 'Bosnia and Herzegovina': 'Bosnia', 'Central African Republic': 'C. African Rep.', 'Dominican Republic': 'Dominican Rep.', 'Papua New Guinea': 'Papua N. G.', 'Saint Vincent and the Grenadines': 'St Vincent', 'Saint Kitts and Nevis': 'St Kitts', 'São Tomé and Príncipe': 'São Tomé', 'Trinidad and Tobago': 'Trinidad', 'United Arab Emirates': 'UAE', 'United Kingdom': 'UK', 'United States': 'USA', 'Antigua and Barbuda': 'Antigua' }
  const shortName = (r) => (r ? SHORT_NAMES[r.n] || r.n : '')
  const labelOf = (r, kind) => (kind === 'cap' ? r.cap : r.n)
  function distract(ans, kind, pool, rnd = Math.random) {
    const seen = new Set([labelOf(ans, kind).toLowerCase()])
    const take = (list, k, out) => { for (const r of shuffle(list.slice(), rnd)) { if (out.length >= k) break; const l = labelOf(r, kind).toLowerCase(); if (seen.has(l)) continue; seen.add(l); out.push(r) } }
    const out = []
    const others = pool.filter((r) => r.c !== ans.c)
    take(others.filter((r) => r.sub === ans.sub), 2, out)
    take(others.filter((r) => r.ct === ans.ct), 3, out)
    take(rows.filter((r) => r.c !== ans.c && eligible(r) && r.ct === ans.ct), 3, out)
    take(rows.filter((r) => r.c !== ans.c), 3, out)
    return shuffle([ans, ...out.slice(0, 3)], rnd)
  }
  function buildRound(mode, cont, only) {
    const pool = poolOf(cont)
    const picks = only ? only.map((c) => byCode.get(c)).filter(Boolean) : pickWeighted(pool, ROUND)
    const kinds = ['flag', 'cap', 'rev']
    const qs = picks.map((r, i) => {
      let k = mode === 'mix' ? kinds[(i + Math.floor(Math.random() * 3)) % 3] : mode
      if (k !== 'flag' && giveaway(r)) k = 'flag'
      return { c: r.c, k, o: distract(r, k, pool.length >= 4 ? pool : rows).map((x) => x.c), p: null }
    })
    return { mode, cont, qs, i: 0, streak: 0, best: 0, fresh: [], at: Date.now(), done: false }
  }

  // ── Quiz ───────────────────────────────────────────────────────────────────
  let advanceT = 0
  function settleTimersForQuiz() { cancel(advanceT); advanceT = 0 }
  function startRound(only) {
    if (!rows.length) return
    closeSheet(true)
    round = buildRound(prefs.mode, prefs.cont, only)
    if (round.qs.length < 1) { round = null; toast('Not enough countries here yet.'); return }
    saveRound()
    paintQuiz(true)
  }
  const saveRound = () => ctx.setState({ round: round && !round.done ? round : null })
  function preload(c) { if (!c) return; const im = new Image(); im.decoding = 'async'; im.src = flagUrl(c, 640) }
  function paintQuiz(first) {
    view = 'quiz'
    const q = round.qs[round.i]; const r = byCode.get(q.c)
    if (!r) { round.i++; if (round.i >= round.qs.length) return finishRound(); return paintQuiz() }
    const cname = round.cont === 'world' ? 'World' : CONT[round.cont].name
    const code = (round.cont === 'world' ? 'WD' : round.cont.toUpperCase()) + '-' + String(round.i + 1).padStart(2, '0')
    const prompt = q.k === 'flag' ? 'Which country flies this flag?' : q.k === 'cap' ? 'What’s the capital of' : 'This is the capital of…'
    const opt = (c, i) => {
      const o = byCode.get(c); if (!o) return ''
      const label = q.k === 'cap' ? o.cap : o.n
      return `<button class="opt" style="--i:${i}" data-opt="${i}" data-code="${o.c}">${q.k === 'rev' ? `<img class="of" src="${flagUrl(o.c, 160)}" alt="" decoding="async">` : `<span class="k">${'ABCD'[i]}</span>`}<span class="ol">${esc(label)}</span></button>`
    }
    el.scroll.innerHTML = `
      <div class="qtop"><button class="ib" data-act="quit" aria-label="Leave round">${svg(IC.x, 20)}</button>
        <div class="dots" aria-label="Question ${round.i + 1} of ${round.qs.length}">${round.qs.map((x, i) => `<i class="${x.p != null ? (x.o[x.p] === x.c ? 'ok' : 'bad') : i === round.i ? 'cur' : ''}"></i>`).join('')}</div>
        <div class="streak${round.streak ? '' : ' z'}" data-r="streak">${svg(IC.flame, 17, 2.2)}<span>${round.streak}</span></div></div>
      <div class="qmain"><div class="pass${first ? ' fadein' : ''}">
        <div class="strip mono"><span>${esc(MODE[q.k].name)} · ${esc(cname)}</span><span class="cc">${code} / ${String(round.qs.length).padStart(2, '0')}</span></div>
        <div class="body" data-code="${r.c}">
          <div class="qk mut">${prompt}</div>
          ${q.k === 'flag' ? `<div class="qflag"><img src="${flagUrl(r.c, 640)}" alt="Mystery flag" decoding="async"></div>`
            : q.k === 'cap' ? `<div class="qname">${esc(r.n)}?</div><div class="qmini mut"><img src="${flagUrl(r.c, 160)}" alt="" decoding="async">${esc(r.sub)}</div>`
            : `<div class="qcap">${svg(IC.pin, 26, 2.4)}<span>${esc(r.cap)}</span></div><div class="mut" style="font-size:13px">${esc(r.sub)}</div>`}
        </div>
      </div>
      <div class="opts">${q.o.map(opt).join('')}</div>
      <div class="fact mut" data-r="fact" aria-live="polite"></div></div>`
    el.scroll.classList.add('qv')
    el.scroll.scrollTop = 0
    el.scroll.querySelectorAll('img').forEach(imgFallback)
    el.foot.innerHTML = `<button class="go sec nextbar" data-act="next" disabled><span class="fill" data-r="fill"></span>${round.i + 1 >= round.qs.length ? 'See results' : 'Next'}${svg(IC.arrow, 19, 2.2)}</button>`
    if (q.p != null) showAnswer(q, false)
    preload(round.qs[round.i + 1]?.c)
  }
  function scoreCountry(c, ok) {
    const r = byCode.get(c); if (!r) return false
    const book = prog[r.ct]; const p = book[c] || [0, 0, 0]
    const fresh = ok && !p[0]
    book[c] = ok ? [p[0] + 1, p[1], Date.now()] : [p[0], p[1] + 1, Date.now()]
    stats.answered++; if (ok) stats.correct++
    markDirty('passport:' + r.ct); markDirty('stats')
    return fresh
  }
  function choose(i) {
    if (view !== 'quiz' || !round) return
    const q = round.qs[round.i]; if (q.p != null) return
    q.p = i
    const ok = q.o[i] === q.c
    const fresh = scoreCountry(q.c, ok)
    if (fresh) round.fresh.push(q.c)
    round.streak = ok ? round.streak + 1 : 0
    round.best = Math.max(round.best, round.streak)
    if (round.streak > stats.bestStreak) stats.bestStreak = round.streak
    saveRound()
    showAnswer(q, true, fresh)
  }
  function showAnswer(q, live, fresh) {
    const ok = q.o[q.p] === q.c; const r = byCode.get(q.c)
    el.scroll.querySelectorAll('[data-opt]').forEach((b) => {
      const i = Number(b.dataset.opt); b.disabled = true; b.style.opacity = '1'
      if (q.o[i] === q.c) b.classList.add('ok'); else if (i === q.p) b.classList.add('bad'); else b.classList.add('dim')
      if (q.o[i] === q.c) { const k = b.querySelector('.k'); if (k) k.innerHTML = svg(IC.check, 16, 3) }
    })
    const dots = el.scroll.querySelectorAll('.dots i'); if (dots[round.i]) dots[round.i].className = ok ? 'ok' : 'bad'
    const sk = el.scroll.querySelector('[data-r=streak]')
    if (sk) { sk.className = 'streak' + (round.streak ? '' : ' z'); sk.querySelector('span').textContent = round.streak; if (live && ok && round.streak > 1) { void sk.offsetWidth; sk.classList.add('pop') } }
    const extra = r.caps.length ? ` (also ${r.caps.map(esc).join(', ')})` : ''
    const fact = el.scroll.querySelector('[data-r=fact]')
    if (fact) fact.innerHTML = q.k === 'cap' ? `${ok ? 'Right — ' : ''}<b>${esc(r.cap)}</b>${extra} is the capital of ${esc(r.n)}.`
      : q.k === 'rev' ? `${ok ? 'Right — ' : ''}<b>${esc(r.cap)}</b> is the capital of <b>${esc(r.n)}</b>.`
        : `${ok ? 'Right — ' : 'That’s '}<b>${esc(r.n)}</b> · capital ${esc(r.cap)}${extra}.`
    if (live && fresh) { const b = el.scroll.querySelector(`[data-opt][data-code="${q.c}"]`); if (b) { b.classList.add('st'); b.insertAdjacentHTML('beforeend', `<span class="ostamp mono" aria-label="New stamp">New<br>stamp</span>`) } }
    const next = el.foot.querySelector('[data-act=next]')
    if (next) {
      next.disabled = false
      if (ok) next.className = 'go nextbar'
      if (live && ok && !reduced && !ctx.paused) {
        const fill = next.querySelector('[data-r=fill]'); next.style.setProperty('--d', '1300ms'); fill?.classList.add('run')
        advanceT = later(() => { advanceT = 0; nextQ() }, 1300)
      }
    }
  }
  function nextQ() {
    if (view !== 'quiz' || !round) return
    settleTimersForQuiz()
    const q = round.qs[round.i]; if (q.p == null) return
    if (round.i + 1 >= round.qs.length) { finishRound(); return }
    round.i++; saveRound(); paintQuiz()
  }
  function finishRound() {
    if (!round) return
    round.done = true
    const s = round.qs.filter((q) => q.p != null && q.o[q.p] === q.c).length
    const answered = round.qs.filter((q) => q.p != null).length
    if (answered) {
      stats.rounds++; if (s === round.qs.length && s >= 5) stats.perfect++
      history.push({ at: Date.now(), m: round.mode, c: round.cont, s, n: round.qs.length })
      history = history.slice(-30)
      markDirty('stats'); markDirty('history')
    }
    ctx.setState({ round: null })
    flush()
    paintResult(s)
  }
  function paintResult(s) {
    view = 'result'
    el.scroll.classList.remove('qv')
    const tot = round.qs.length
    const missed = round.qs.filter((q) => q.p != null && q.o[q.p] !== q.c)
    const ratio = s / tot
    const title = ratio === 1 ? 'Perfect landing!' : ratio >= 0.8 ? 'Smooth flight' : ratio >= 0.5 ? 'Landed safely' : 'Bumpy ride — try again'
    const cname = round.cont === 'world' ? 'World' : CONT[round.cont].name
    const pBest = history.filter((h) => h.c === round.cont && h.m === round.mode).slice(0, -1).reduce((m, h) => Math.max(m, h.s / (h.n || 10)), 0)
    el.scroll.innerHTML = `
      <div class="res fadein"><div class="lbl mono">Arrived · ${esc(cname)} · ${esc(MODE[round.mode].name)}</div><h3>${title}</h3>
        <div class="score" data-r="score">0<small>/${tot}</small></div>
        <div class="chips">${round.fresh.length ? `<span class="pill gold">+${round.fresh.length} new ${round.fresh.length === 1 ? 'stamp' : 'stamps'}</span>` : ''}
          ${round.best > 1 ? `<span class="pill">${svg(IC.flame, 13, 2.2)}Best streak ${round.best}</span>` : ''}
          ${ratio > pBest && history.length > 1 && pBest > 0 ? '<span class="pill" style="color:var(--ok);background:color-mix(in srgb,var(--ok) 14%,transparent)">Personal best</span>' : ''}</div></div>
      <div class="card g10"><div class="grid10">${round.qs.map((q, i) => { const r = byCode.get(q.c); const ok = q.o[q.p] === q.c; return `<div class="g1${round.fresh.includes(q.c) ? ' nw' : ''}" style="--i:${i}" data-code="${q.c}"><img src="${flagUrl(q.c, 160)}" alt="" decoding="async"><span>${esc(shortName(r) || q.c)}</span><i class="${ok ? 'ok' : 'bad'}">${ok ? '✓' : '×'}</i></div>` }).join('')}</div></div>
      ${missed.length ? `<div class="sh"><h2>To review</h2><span class="mut">${missed.length} to learn</span></div><div class="card mis">${missed.map((q) => { const r = byCode.get(q.c); const g = byCode.get(q.o[q.p]); return `<div class="mr" data-code="${q.c}"><img src="${flagUrl(q.c, 160)}" alt="" decoding="async"><div class="t"><b>${esc(r.n)} · ${esc(r.cap)}</b><span class="mut">You said ${esc(q.k === 'cap' ? g?.cap : g?.n)}</span></div></div>` }).join('')}</div>` : ''}`
    el.scroll.scrollTop = 0
    el.scroll.querySelectorAll('img').forEach(imgFallback)
    el.foot.innerHTML = `<div class="acts">${missed.length ? `<button class="go" data-act="review">${svg(IC.retry, 19, 2.2)}Replay the ${missed.length} I missed</button>` : `<button class="go" data-act="again">${svg(IC.plane, 21, 2)}Another round</button>`}
      <button class="go sec" data-act="home">Back to passport</button></div>`
    const sc = el.scroll.querySelector('[data-r=score]')
    tween('score', 0, s, (v) => { sc.firstChild.nodeValue = String(Math.round(v)) }, 800)
    if (ratio >= 0.9) later(() => burst(1), 250)
    else if (round.fresh.length >= 3) later(() => burst(0.4), 250)
  }

  // ── Sheets ─────────────────────────────────────────────────────────────────
  function openSheet(title, bodyHtml, onClick) {
    closeSheet(true)
    const layer = document.createElement('div'); layer.className = 'layer'
    layer.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grab"><span></span></div>
      <div class="shd"><h3>${esc(title)}</h3><button class="ib" data-close aria-label="Close">${svg(IC.x, 18)}</button></div><div class="sbody">${bodyHtml}</div></div>`
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight; layer.classList.add('open')
    layer.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]') || e.target.classList.contains('scrim')) { closeSheet(); return }
      onClick?.(e)
    })
    let sy = 0; let dy = 0; let drag = false
    panel.addEventListener('pointerdown', (e) => { if (!e.target.closest('.grab,.shd') || e.target.closest('button')) return; drag = true; sy = e.clientY; dy = 0; panel.classList.add('drag'); panel.setPointerCapture?.(e.pointerId) })
    panel.addEventListener('pointermove', (e) => { if (!drag) return; dy = Math.max(0, e.clientY - sy); panel.style.transform = `translateY(${dy}px)` })
    const up = () => { if (!drag) return; drag = false; panel.classList.remove('drag'); if (dy > 80) closeSheet(); else panel.style.transform = '' }
    panel.addEventListener('pointerup', up); panel.addEventListener('pointercancel', up)
    sheet = { layer, panel }
    return layer
  }
  function closeSheet(instant) {
    const s = sheet; if (!s) return
    sheet = null
    s.layer.classList.remove('open'); s.panel.style.transform = ''
    if (instant || reduced) s.layer.remove(); else later(() => s.layer.remove(), 340)
  }
  let atlasFilter = 'all'
  function openAtlas() {
    if (!rows.length) return
    const cont = prefs.cont
    const layer = openSheet(`Atlas · ${cont === 'world' ? 'World' : CONT[cont].name}`, `<div class="seg" data-r="seg">${[['all', 'All'], ['todo', 'To learn'], ['done', 'Stamped']].map(([k, l]) => `<button data-af="${k}" class="${k === atlasFilter ? 'on' : ''}">${l}</button>`).join('')}</div><div data-r="alist"></div>`, (e) => {
      const b = e.target.closest('[data-af]'); if (!b) return
      atlasFilter = b.dataset.af
      layer.querySelectorAll('[data-af]').forEach((x) => x.classList.toggle('on', x === b))
      fill()
    })
    const list = layer.querySelector('[data-r=alist]')
    function fill() {
      const all = poolOf(cont)
      const items = all.filter((r) => atlasFilter === 'all' || (atlasFilter === 'done' ? stamped(r.c) : !stamped(r.c)))
      if (!items.length) { list.innerHTML = `<p class="mut" style="text-align:center;padding:24px 8px;font-size:14px">${atlasFilter === 'done' ? 'No stamps here yet — play a round to collect some.' : 'Every country here is stamped. Impressive!'}</p>`; return }
      list.innerHTML = items.map((r) => { const p = rec(r.c); const st = p?.[0] ? (p[1] > p[0] ? 'm' : 's') : p?.[1] ? 'm' : 'u'; return `<div class="ar" data-code="${r.c}"><img src="${flagUrl(r.c, 160)}" alt="" loading="lazy" decoding="async"><div class="t"><b>${esc(r.n)}</b><span class="mut">${esc(r.cap)}${r.caps.length ? ' · ' + r.caps.map(esc).join(', ') : ''}</span></div><span class="sb ${st}">${st === 's' ? 'STAMPED' : st === 'm' ? 'REVIEW' : 'NEW'}</span></div>` }).join('')
      list.querySelectorAll('img').forEach(imgFallback)
    }
    fill()
  }
  function openSettings() {
    const layer = openSheet('Settings', `
      <div class="setr"><div class="t">Include territories<span class="mut">Adds places like Greenland, Puerto Rico and Hong Kong</span></div><button class="tg${prefs.terr ? ' on' : ''}" data-set="terr" role="switch" aria-checked="${prefs.terr}" aria-label="Include territories"></button></div>
      <div class="setr"><div class="t">Reset progress<span class="mut">Clears every stamp, streak and flight</span></div><button class="danger" data-set="reset">Reset</button></div>
      <p class="mut" style="font-size:12px;line-height:1.45;margin:14px 0 4px">Countries you miss come back sooner; ones you know well show up less. Capitals follow the mledoze/countries dataset.</p>`, (e) => {
      const b = e.target.closest('[data-set]'); if (!b) return
      if (b.dataset.set === 'terr') { prefs.terr = !prefs.terr; b.classList.toggle('on', prefs.terr); b.setAttribute('aria-checked', prefs.terr); ctx.setState({ terr: prefs.terr }); paintHome() }
      if (b.dataset.set === 'reset') {
        if (b.dataset.armed) { resetAll(); closeSheet(); return }
        b.dataset.armed = '1'; b.textContent = 'Tap again to confirm'
        later(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Reset' } }, 3500)
      }
    })
    return layer
  }
  function resetAll() {
    for (const k of Object.keys(prog)) prog[k] = {}
    stats = { rounds: 0, perfect: 0, bestStreak: 0, answered: 0, correct: 0 }
    history = []; daily = { ymd: '', code: '', pick: '', days: 0, last: '' }
    dirty.clear()
    const keys = [...Object.keys(prog).map((k) => 'passport:' + k), 'stats', 'history', 'daily']
    Promise.all(keys.map((k) => Promise.resolve().then(() => ctx.store.delete(k)))).catch(() => toast('Couldn’t reset everywhere — check your connection.'))
    shownStamps = 0
    paintHome(); toast('Progress reset. Fresh passport!')
  }
  let toastT = 0
  function toast(msg) {
    app.querySelector('.toast')?.remove(); cancel(toastT)
    const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg
    app.appendChild(t); toastT = later(() => t.remove(), 2600)
  }

  // ── Confetti (canvas, one burst, stops itself) ─────────────────────────────
  function burst(power = 1) {
    if (reduced || ctx.paused) return
    stopConfetti()
    const cv = document.createElement('canvas'); cv.className = 'confetti'
    const w = app.clientWidth || 390; const h = app.clientHeight || 844; const dpr = Math.min(2, window.devicePixelRatio || 1)
    cv.width = w * dpr; cv.height = h * dpr; cv.style.width = w + 'px'; cv.style.height = h + 'px'
    app.appendChild(cv)
    const g = cv.getContext('2d'); g.scale(dpr, dpr)
    const cols = ['#ff5b3a', '#ff8a3d', '#e9c46a', '#4f7cff', '#1fae6a', '#14b8c4', '#9b5cf6']
    const parts = Array.from({ length: Math.round(110 * power) }, () => ({ x: w / 2 + (Math.random() - 0.5) * 80, y: h * 0.32, vx: (Math.random() - 0.5) * 9, vy: -Math.random() * 10 - 4, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3, s: 5 + Math.random() * 6, c: cols[Math.floor(Math.random() * cols.length)] }))
    confetti = { cv, g, parts, w, h, t0: 0 }
    kick()
  }
  function drawConfetti(now) {
    const c = confetti; if (!c.t0) c.t0 = now
    const t = now - c.t0
    c.g.clearRect(0, 0, c.w, c.h)
    for (const p of c.parts) {
      p.vy += 0.32; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr
      c.g.save(); c.g.translate(p.x, p.y); c.g.rotate(p.r); c.g.globalAlpha = Math.max(0, 1 - t / 2400)
      c.g.fillStyle = p.c; c.g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); c.g.restore()
    }
    if (t > 2400) stopConfetti()
  }
  function stopConfetti() { if (confetti) { confetti.cv.remove(); confetti = null } }

  // ── Events ─────────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    if (e.target.closest('.layer')) return
    const t = e.target
    const mode = t.closest('[data-mode]'); if (mode) { prefs.mode = mode.dataset.mode; ctx.setState({ mode: prefs.mode }); el.scroll.querySelectorAll('[data-mode]').forEach((b) => { const on = b === mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on) }); paintFoot(); return }
    const cont = t.closest('[data-cont]'); if (cont) { prefs.cont = cont.dataset.cont; ctx.setState({ cont: prefs.cont }); el.scroll.querySelectorAll('[data-cont]').forEach((b) => { const on = b === cont; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on) }); paintFoot(); return }
    const opt = t.closest('[data-opt]'); if (opt) { choose(Number(opt.dataset.opt)); return }
    const dly = t.closest('[data-daily]'); if (dly) { answerDaily(dly.dataset.daily); return }
    const a = t.closest('[data-act]')?.dataset.act
    if (a === 'start' || a === 'again') startRound()
    else if (a === 'review') { const missed = round?.qs.filter((q) => q.p != null && q.o[q.p] !== q.c).map((q) => q.c) || []; if (missed.length) startRound(missed) }
    else if (a === 'next') nextQ()
    else if (a === 'quit') confirmQuit()
    else if (a === 'home') { round = null; paintHome() }
    else if (a === 'atlas') openAtlas()
    else if (a === 'settings') openSettings()
    else if (a === 'retry') boot()
  })
  function confirmQuit() {
    const answered = round?.qs.filter((q) => q.p != null).length || 0
    if (!answered) { round = null; ctx.setState({ round: null }); paintHome(); return }
    openSheet('Leave this flight?', `<p class="mut" style="font-size:15px;line-height:1.4;margin:0 0 16px">Your ${answered} ${answered === 1 ? 'answer counts' : 'answers count'} toward your passport either way.</p>
      <div class="acts"><button class="go" data-q="end">Land now &amp; see results</button><button class="go sec" data-q="leave">Leave without results</button><button class="go sec" data-q="stay">Keep flying</button></div>`, (e) => {
      const q = e.target.closest('[data-q]')?.dataset.q; if (!q) return
      closeSheet(true)
      if (q === 'end') { round.qs = round.qs.filter((x) => x.p != null); finishRound() }
      else if (q === 'leave') { round = null; ctx.setState({ round: null }); paintHome() }
    })
  }
  function onKey(e) {
    if (sheet || e.metaKey || e.ctrlKey || e.altKey) return
    if (view === 'quiz') {
      const i = ['1', '2', '3', '4'].indexOf(e.key); if (i < 0) { const j = ['a', 'b', 'c', 'd'].indexOf(e.key.toLowerCase()); if (j >= 0) choose(j) } else choose(i)
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); nextQ() }
    }
  }
  document.addEventListener('keydown', onKey)

  // ── Lifecycle ──────────────────────────────────────────────────────────────
  const offPause = ctx.onPause?.(() => {
    if (advanceT) { cancel(advanceT); advanceT = 0; el.foot.querySelector('[data-r=fill]')?.classList.remove('run') }
    settle(); flush()
  })
  const offResume = ctx.onResume?.(() => { if (view === 'home') paintHome() })
  ctx.onCleanup(() => {
    try { flush() } catch {}
    alive = false
    for (const t of timers) clearTimeout(t); timers.clear()
    if (raf) cancelAnimationFrame(raf); raf = 0
    tweens.clear(); confetti = null
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Boot ───────────────────────────────────────────────────────────────────
  let booting = false
  async function boot() {
    if (booting) return
    booting = true
    loadErr = ''
    if (!rows.length) {
      paintSkeleton()
    }
    try {
      const rs = await fetchCountries()
      if (!alive) return
      setRows(rs); fromSnap = false
      ctx.setState({ cc: { v: 1, at: Date.now(), rows: packRows(rs) } })
    } catch (e) {
      if (!alive) return
      loadErr = e?.message || 'Network error.'
      if (rows.length) toast('Offline — using your saved country list.')
    } finally { booting = false }
    if (!alive) return
    if (view === 'home') paintHome()
  }

  const storeP = loadStore()
  // Last good list from ctx.state paints at once; the network refresh swaps in.
  if (rows.length) {
    await storeP
    if (!alive) return
    if (S.round && resumeRound(S.round)) paintQuiz(true); else paintHome()
    boot()
  } else {
    await Promise.all([storeP, boot()])
    if (!alive) return
    if (rows.length && S.round && resumeRound(S.round)) paintQuiz(true)
  }
  if (!storeOk) toast('Your passport couldn’t load — progress won’t sync right now.')

  function resumeRound(r) {
    if (!r || !Array.isArray(r.qs) || !r.qs.length || r.done) return false
    const qs = r.qs.filter((q) => q && byCode.has(q.c) && Array.isArray(q.o) && q.o.length >= 2 && ['flag', 'cap', 'rev'].includes(q.k))
    if (!qs.length) return false
    round = { mode: MODE[r.mode] ? r.mode : 'flag', cont: CONT[r.cont] ? r.cont : 'world', qs, i: Math.min(Math.max(0, r.i | 0), qs.length - 1), streak: r.streak | 0, best: r.best | 0, fresh: Array.isArray(r.fresh) ? r.fresh : [], at: r.at || Date.now(), done: false }
    return true
  }
}
