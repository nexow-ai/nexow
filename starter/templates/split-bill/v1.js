// nexow:mobile-ready
// Split the Bill — a paper receipt that splits itself: bill + tax + tip shared between friends,
// evenly, by shares (1½ for the big eater, 0 for the birthday person) or item by item.
//
// STORAGE (ctx.store, one key per record so two phones editing the same group merge cleanly)
//   bill        -> { title, currency, mode ('even'|'shares'|'items'), subtotal, tax, taxMode ('pct'|'amt'),
//                    tipPct, tipOn ('pre'|'post'), roundUp (bool), payer (person id|null), sample? }
//   person:<id> -> { id, name, color (0..7), weight (shares, 0..10 step .5), settled (bool), order, sample? }
//   item:<id>   -> { id, name, price, who: [person ids] (empty = everyone), order, sample? }
//   meta        -> { seeded: true }   the example dinner is only ever added once
// ctx.state    -> { details: bool }   per-person breakdown lines shown or hidden
// Pure calculation on the device: no network. Shares are allocated to the cent (largest remainder),
// so the people always add up to the receipt total exactly.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('sb')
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
  // Signature: a cream thermal-paper receipt with a torn edge, raspberry ink, confetti-colored diners.
  const PCOL = [
    { l: '#f0604d', d: '#ff7d6b' }, { l: '#e8a019', d: '#fbbf3c' }, { l: '#0fa898', d: '#2dd4bf' }, { l: '#3388ee', d: '#5aa8ff' },
    { l: '#8457e8', d: '#a78bfa' }, { l: '#d6246e', d: '#ff5c9a' }, { l: '#5ea312', d: '#9be15d' }, { l: '#5b6b82', d: '#9aa8bd' }
  ]
  let dark = false
  const pc = (i) => (dark ? PCOL[(i | 0) % 8].d : PCOL[(i | 0) % 8].l)
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#2a0f1c', 0.28) : mix(bg0, '#f7e8ee', 0.8)
    const paper = dark ? mix(bg, '#fff3e6', 0.075) : '#fffaf1'
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.11) : mix('#ffffff', '#7a2a4a', 0.065),
      '--track': dark ? mix(bg, '#ffffff', 0.08) : mix(bg, '#7a2a4a', 0.09),
      '--segon': dark ? mix(bg, '#ffffff', 0.2) : '#ffffff',
      '--swoff': dark ? mix(bg, '#ffffff', 0.24) : mix('#ffffff', '#4a1830', 0.16),
      '--paper': paper,
      '--pink': dark ? mix(paper, '#ff5c9a', 0.1) : '#fbe3ec',
      '--tx': tx,
      '--mu': mix(tx, bg, 0.42),
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#ffffff', '#4a1830', 0.11),
      '--dash': dark ? mix(paper, tx, 0.22) : mix(paper, '#4a2a1a', 0.22),
      '--ac': dark ? '#ff5c9a' : '#d61f69',
      '--ac-soft': dark ? mix(bg, '#ff5c9a', 0.18) : mix('#ffffff', '#d61f69', 0.1),
      '--ac-ink': dark ? '#22060f' : '#ffffff',
      '--ok': dark ? '#3ddc97' : '#0e9f6e',
      '--hot': dark ? '#ff7a66' : '#e5412d',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(60,10,30,.05), 0 10px 28px rgba(60,10,30,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.12)}` : '1px solid transparent',
      '--paper-shadow': dark ? 'drop-shadow(0 0 0.6px rgba(255,255,255,.22))' : 'drop-shadow(0 12px 18px rgba(90,20,40,.10)) drop-shadow(0 1px 1px rgba(90,20,40,.08))',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(40,8,20,.32)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const CURS = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'MXN', 'JPY']
  const fmtCache = new Map()
  const frac = () => (bill.currency === 'JPY' ? 0 : 2)
  const money = (v, digits = frac()) => {
    const k = bill.currency + '|' + digits
    let f = fmtCache.get(k)
    if (!f) {
      try { f = new Intl.NumberFormat(LOC, { style: 'currency', currency: bill.currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: digits, maximumFractionDigits: digits }) } catch { f = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD' }) }
      fmtCache.set(k, f)
    }
    return f.format(v)
  }
  const sym = () => money(0, 0).replace(/[\d.,\s]/g, '') || '$'
  const nf = new Intl.NumberFormat(LOC, { maximumFractionDigits: 3 })
  const fmtDate = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const initial = (s) => (String(s || '?').trim()[0] || '?').toUpperCase()
  const parseAmt = (s) => {
    let t = String(s ?? '').trim()
    if (!t.includes('.') && /,\d{1,2}$/.test(t)) t = t.replace(',', '.')
    const n = parseFloat(t.replace(/[^0-9.]/g, ''))
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 1e7) : 0
  }
  const shareTxt = (w) => {
    if (w === 0) return 'Skips'
    const whole = Math.floor(w), half = w - whole >= 0.5
    return (whole ? whole : '') + (half ? '½' : '') + (w === 1 ? ' share' : ' shares')
  }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    gear: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2.2"/><circle cx="10" cy="17" r="2.2"/>',
    share: '<path d="M12 3.5v12M7.5 8L12 3.5 16.5 8"/><path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13"/>',
    fresh: '<path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4z"/><path d="M9.5 9h5M9.5 13h5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>'
  }
  const SAMPLE_PEOPLE = [['Maya', 5], ['Leo', 3], ['Sam', 1], ['Priya', 2]]
  const SAMPLE_ITEMS = [['Margherita pizza', 18, [0]], ['Truffle fries', 9, []], ['Caesar salad', 14, [3]], ['Dry-aged ribeye', 38, [1]], ['Yuzu mocktail', 7, [3]], ['Bottle of Barbera', 42, [0, 1, 2]], ['Tiramisu', 11, [2, 3]]]
  const QUICK_NAMES = ['Alex', 'Jordan', 'Sam', 'Taylor', 'Chris', 'Mia', 'Noah', 'Emma', 'Liam', 'Zoe']
  const defBill = () => ({ title: 'Dinner', currency: 'USD', mode: 'even', subtotal: 0, tax: 0, taxMode: 'pct', tipPct: 18, tipOn: 'pre', roundUp: false, payer: null })

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'sb-app'
  app.innerHTML = `
<style>
#root.sb{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.sb>#sb-app{overflow:hidden!important;min-height:0}
#sb-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#sb-app *{box-sizing:border-box}
#root #sb-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .12s,background .2s,color .2s}
#root #sb-app button:active{transform:scale(.96)}
#root #sb-app svg{max-height:none!important}
#sb-app .ic{width:20px;height:20px;flex:none}
#sb-app .mono{font-family:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:-.01em}
#sb-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
/* header */
#sb-app .hd{display:flex;align-items:flex-end;gap:12px;padding:2px 2px 14px}
#sb-app .hd .t{flex:1;min-width:0}
#sb-app .eyebrow{font-size:12.5px;font-weight:750;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);white-space:nowrap}
#root #sb-app .ttl{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;margin-top:2px;font-size:29px;line-height:1.1;font-weight:800;letter-spacing:-.025em;max-width:100%;overflow:hidden;white-space:normal;overflow-wrap:break-word;text-align:left}
#root #sb-app .rbtn{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--mu);flex:none}
/* example banner */
#sb-app .ex{display:flex;align-items:center;gap:10px;padding:8px 8px 8px 14px;margin-bottom:14px;border-radius:18px;background:var(--ac-soft);border:1.5px dashed color-mix(in srgb,var(--ac) 40%,transparent);font-size:13.5px;font-weight:650}
#sb-app .ex span{flex:1;min-width:0}
#sb-app .ex b{color:var(--ac)}
#root #sb-app .ex button{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--tx);font-size:13.5px;font-weight:750;box-shadow:var(--shadow)}
/* receipt */
#sb-app .rcw{filter:var(--paper-shadow);margin:0 2px}
#sb-app .rc{background:var(--paper);border-radius:22px 22px 0 0;padding:16px 18px 10px;color:var(--tx)}
#sb-app .tear{height:12px;background:linear-gradient(135deg,var(--paper) 50%,transparent 50%) 0 0/14px 12px repeat-x,linear-gradient(225deg,var(--paper) 50%,transparent 50%) 0 0/14px 12px repeat-x}
#sb-app .rhd{display:flex;justify-content:space-between;align-items:center;font-size:11.5px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--mu);gap:10px;white-space:nowrap}
#sb-app .rhd span{overflow:hidden;text-overflow:ellipsis}
#sb-app .dash{border-top:1.5px dashed var(--dash);margin:10px 0}
#sb-app .ln{display:flex;align-items:baseline;gap:8px;font-size:14px;line-height:1.75;white-space:nowrap}
#sb-app .ln .k{color:var(--mu)}
#sb-app .ln .k em{font-style:normal;color:var(--tx);opacity:.75;margin-left:4px}
#sb-app .ln .dots{flex:1;min-width:8px;border-bottom:1.5px dotted var(--dash);transform:translateY(-4px)}
#sb-app .ln .v{font-weight:650}
#sb-app .ln.plus .v{color:var(--ac)}
#sb-app .totr{display:flex;align-items:flex-end;justify-content:space-between;gap:10px;margin-top:2px}
#sb-app .totr .k{font-size:12px;font-weight:800;letter-spacing:.16em;color:var(--ac);padding-bottom:9px}
#sb-app .tot{font-size:46px;line-height:1.02;font-weight:800;letter-spacing:-.035em;white-space:nowrap}
#sb-app .bar{display:flex;gap:3px;height:14px;margin:14px 0 8px;border-radius:7px;overflow:hidden;background:var(--sf2)}
#sb-app .bar i{display:block;height:100%;min-width:3px;border-radius:3px;transition:flex-grow .5s cubic-bezier(.2,.8,.2,1)}
#sb-app .lg{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12.5px;font-weight:650;color:var(--mu)}
#sb-app .lg span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
#sb-app .lg i{width:8px;height:8px;border-radius:50%;display:block}
#sb-app .rnote{text-align:center;font-size:13px;color:var(--mu);margin:6px 0 2px}
#root #sb-app .rnote button{color:var(--ac);font-weight:750;font-size:13px;padding:6px 4px}
/* mode switch */
#sb-app .seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;padding:4px;border-radius:18px;background:var(--track)}
#root #sb-app .seg button{height:40px;border-radius:14px;font-size:14.5px;font-weight:750;color:var(--mu);display:flex;align-items:center;justify-content:center;gap:6px}
#root #sb-app .seg button.on{background:var(--segon);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.14)}
#sb-app .mode{margin-top:18px}
#sb-app .mhint{margin:8px 6px 0;font-size:13px;color:var(--mu);text-align:center}
/* sections */
#sb-app .row-l{display:flex;align-items:center;justify-content:space-between;margin:22px 4px 8px;gap:10px}
#sb-app .row-l h2{margin:0;font-size:13px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#sb-app .row-l span{font-size:13px;color:var(--mu);font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .row-l span b{color:var(--ok)}
#sb-app .card{background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:22px;overflow:hidden}
#sb-app .amt{display:flex;align-items:center;gap:6px;padding:8px 18px;min-height:76px}
#sb-app .amt .cs{font-size:28px;font-weight:750;color:var(--mu)}
#sb-app input.big{flex:1;min-width:0;height:60px!important;border:0;background:transparent;color:var(--tx);font:inherit;font-size:38px!important;font-weight:800;letter-spacing:-.03em;outline:0;padding:0;user-select:text;-webkit-user-select:text}
#sb-app input.big::placeholder{color:var(--mu);opacity:.5}
#sb-app .amt small{font-size:12.5px;color:var(--mu);font-weight:650;text-align:right;line-height:1.25;white-space:nowrap}
/* tip & tax */
#sb-app .tip{padding:14px 16px 12px}
#sb-app .tiph{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
#sb-app .tiph b{font-size:16px;font-weight:800}
#sb-app .tiph span{font-size:15px;font-weight:750;color:var(--ac);white-space:nowrap}
#sb-app .chips{display:flex;flex-wrap:wrap;gap:6px}
#sb-app .tip .chips{margin-top:10px;display:grid;grid-template-columns:repeat(5,1fr)}
#root #sb-app .chip{height:38px;padding:0 12px;border-radius:19px;background:var(--sf2);font-size:14px;font-weight:750;color:var(--tx);display:inline-flex;align-items:center;justify-content:center;gap:6px}
#root #sb-app .chip.on{background:var(--ac);color:var(--ac-ink)}
#root #sb-app .chip.on i{box-shadow:0 0 0 2px var(--ac-ink)}
#root #sb-app .chip i{width:10px;height:10px;border-radius:50%;display:block;flex:none}
#root #sb-app .chip .cki{width:16px;height:16px;margin-left:-2px}
#root #sb-app .chip.cc.on{background:var(--sf2);box-shadow:inset 0 0 0 2.5px var(--tx)}
#root #sb-app .chip.cc.on i{box-shadow:none}
#sb-app input[type=range]{-webkit-appearance:none;appearance:none;display:block;width:100%;height:34px;min-height:0!important;margin:6px 0 0;background:transparent;touch-action:pan-y;outline:0}
#sb-app input[type=range]::-webkit-slider-runnable-track{height:8px;border-radius:4px;background:linear-gradient(to right,var(--ac) var(--p,50%),var(--sf2) var(--p,50%))}
#sb-app input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:28px;height:28px;margin-top:-10px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25),0 0 0 4px color-mix(in srgb,var(--ac) 22%,transparent)}
#sb-app input[type=range]::-moz-range-track{height:8px;border-radius:4px;background:var(--sf2)}
#sb-app input[type=range]::-moz-range-progress{height:8px;border-radius:4px;background:var(--ac)}
#sb-app input[type=range]::-moz-range-thumb{width:28px;height:28px;border:0;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25)}
#sb-app .opt{display:flex;align-items:center;gap:10px;padding:0 12px 0 16px;min-height:58px;border-top:1px solid var(--hair)}
#sb-app .opt .ol{flex:1;min-width:0}
#sb-app .opt .ol b{display:block;font-size:15.5px;font-weight:700}
#sb-app .opt .ol small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app input.sm{width:84px;height:40px!important;min-height:0!important;border:1.5px solid var(--hair);border-radius:12px;padding:0 10px;background:var(--bg);color:var(--tx);font:inherit;font-size:16px!important;font-weight:700;text-align:right;outline:0;user-select:text;-webkit-user-select:text}
#sb-app input.sm:focus,#sb-app input.in:focus{border-color:var(--ac)}
#sb-app .mini{display:flex;background:var(--sf2);border-radius:12px;padding:3px;gap:2px}
#root #sb-app .mini button{width:36px;height:34px;border-radius:9px;font-size:14px;font-weight:800;color:var(--mu)}
#root #sb-app .mini button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 2px rgba(0,0,0,.12)}
#root #sb-app .sw{width:52px;height:32px;border-radius:16px;background:var(--swoff);position:relative;flex:none;transition:background .2s}
#sb-app .sw::after{content:"";position:absolute;left:3px;top:3px;width:26px;height:26px;border-radius:13px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .22s cubic-bezier(.2,.8,.2,1)}
#root #sb-app .sw.on{background:var(--ac)}
#sb-app .sw.on::after{transform:translateX(20px)}
/* people */
#sb-app .pp{padding:10px 10px 10px 12px}
#sb-app .pr{display:flex;align-items:center;gap:10px;min-height:48px}
#sb-app .pd{display:flex;align-items:center;gap:10px;margin:6px 0 2px 54px;font-size:12.5px;font-weight:600;color:var(--mu);min-width:0}
#sb-app .pd span{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .pp+.pp{border-top:1px solid var(--hair)}
#sb-app.stag .pp,#sb-app.stag .it{opacity:0;animation:sb-in .42s cubic-bezier(.2,.8,.2,1) forwards;animation-delay:calc(var(--i,0) * 50ms)}
@keyframes sb-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
#sb-app .av{width:42px;height:42px;border-radius:21px;display:grid;place-items:center;font-size:17px;font-weight:800;color:#fff;flex:none;background:var(--c);box-shadow:inset 0 -2px 0 rgba(0,0,0,.12)}
#root #sb-app .pi{flex:1;min-width:0;text-align:left;display:flex;align-items:center;gap:12px;min-height:48px}
#sb-app .pi .pt{flex:1;min-width:0}
#sb-app .pi b{display:block;font-size:16px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .pi small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .tag{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:6px;background:var(--ac-soft);color:var(--ac);font-size:10.5px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;vertical-align:2px}
#sb-app .pa{font-size:18px;font-weight:800;letter-spacing:-.02em;white-space:nowrap;text-align:right}
#sb-app .pp.done .pa{color:var(--mu);text-decoration:line-through;text-decoration-thickness:2px;text-decoration-color:color-mix(in srgb,var(--ok) 70%,transparent)}
#root #sb-app .ck{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;flex:none;border:2px solid var(--hair);color:transparent}
#root #sb-app .ck.on{background:var(--ok);border-color:var(--ok);color:#fff;animation:sb-pop .38s cubic-bezier(.3,1.6,.5,1)}
#root #sb-app .ck .ic{width:20px;height:20px}
#sb-app .ckgap{width:40px;flex:none}
@keyframes sb-pop{0%{transform:scale(.6)}100%{transform:scale(1)}}
#sb-app .stp{display:flex;align-items:center;gap:0;background:var(--sf2);border-radius:20px;padding:2px;flex:none}
#root #sb-app .stp button{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;color:var(--tx)}
#sb-app .stp button .ic{width:16px;height:16px}
#sb-app .stp output{min-width:30px;text-align:center;font-weight:800;font-size:15px}
#root #sb-app .addr{display:flex;align-items:center;gap:10px;width:100%;padding:0 16px;height:54px;border-top:1px solid var(--hair);color:var(--ac);font-weight:750;font-size:15.5px}
#sb-app .card>.addr:first-child{border-top:0}
/* items */
#root #sb-app .it{display:flex;align-items:center;gap:12px;width:100%;padding:10px 16px;min-height:60px;text-align:left}
#sb-app .it+.it{border-top:1px solid var(--hair)}
#sb-app .it .in2{flex:1;min-width:0}
#sb-app .it b{display:block;font-size:15.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .who{display:flex;align-items:center;margin-top:4px;min-height:18px}
#sb-app .who i{width:18px;height:18px;border-radius:9px;display:grid;place-items:center;font-style:normal;font-size:9.5px;font-weight:800;color:#fff;border:2px solid var(--sf);margin-left:-5px;flex:none}
#sb-app .who i:first-child{margin-left:0}
#sb-app .who em{font-style:normal;font-size:12px;color:var(--mu);font-weight:650;margin-left:6px;white-space:nowrap}
#sb-app .it .ip{font-size:16px;font-weight:750;white-space:nowrap}
#sb-app .empty{padding:22px 18px 18px;text-align:center}
#sb-app .empty b{display:block;font-size:17px;font-weight:800}
#sb-app .empty p{margin:6px 0 0;color:var(--mu);font-size:14px}
/* actions */
#sb-app .acts{display:flex;gap:10px;margin-top:22px}
#root #sb-app .pri{flex:1;height:54px;border-radius:27px;background:var(--ac);color:var(--ac-ink);font-size:16.5px;font-weight:800;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 10px 24px -12px color-mix(in srgb,var(--ac) 80%,transparent)}
#root #sb-app .sec{height:54px;padding:0 18px;border-radius:27px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx);font-size:16px;font-weight:750;display:flex;align-items:center;gap:8px}
#sb-app .foot{margin:18px 8px 0;text-align:center;font-size:12px;color:var(--mu);line-height:1.45}
/* skeleton + error */
#sb-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:sb-sh 1.2s linear infinite;border-radius:18px}
@keyframes sb-sh{from{background-position:200% 0}to{background-position:-200% 0}}
#sb-app .err{margin-top:40px;padding:26px 20px;text-align:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:24px}
#sb-app .err b{display:block;font-size:18px;font-weight:800}
#sb-app .err p{color:var(--mu);margin:6px 0 16px}
#root #sb-app .err button{height:48px;padding:0 26px;border-radius:24px;background:var(--ac);color:var(--ac-ink);font-weight:800}
/* sheet */
#sb-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #sb-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#sb-app .layer.show{display:block}
#sb-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#sb-app .layer.open .scrim{opacity:1}
#root #sb-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:28px 28px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#root #sb-app .layer.open .panel{transform:translateY(0)}
#root #sb-app .panel.drag{transition:none}
#sb-app .grab{height:26px;display:grid;place-items:center;touch-action:none;flex:none}
#sb-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#sb-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain}
#sb-app .shd{display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;gap:10px}
#sb-app .shd b{font-size:20px;font-weight:800}
#root #sb-app .shd button{width:36px;height:36px;border-radius:18px;background:var(--sf2);display:grid;place-items:center;color:var(--mu)}
#sb-app .lbl{margin:16px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#sb-app input.in{width:100%;height:50px;min-height:0!important;border:1.5px solid var(--hair);border-radius:16px;padding:0 14px;background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:650;outline:0;user-select:text;-webkit-user-select:text}
#sb-app .rrow{display:flex;gap:10px;align-items:center}
#sb-app .rrow .in{flex:1;min-width:0}
#sb-app .bigstp{display:flex;align-items:center;justify-content:space-between;background:var(--sf2);border-radius:18px;padding:5px}
#root #sb-app .bigstp button{width:48px;height:48px;border-radius:14px;background:var(--sf);display:grid;place-items:center;box-shadow:0 1px 3px rgba(0,0,0,.08)}
#sb-app .bigstp output{font-size:20px;font-weight:800}
#sb-app .swrow{display:flex;align-items:center;gap:12px;margin-top:16px;padding:12px 14px;border-radius:16px;background:var(--sf2)}
#sb-app .swrow div{flex:1;min-width:0}
#sb-app .swrow b{display:block;font-size:15.5px;font-weight:700}
#sb-app .swrow small{display:block;font-size:12.5px;color:var(--mu)}
#sb-app .sinfo{margin-top:10px;font-size:13px;color:var(--mu);line-height:1.4}
#sb-app .sinfo b{color:var(--tx)}
#sb-app .sact{display:flex;gap:10px;margin-top:22px}
#root #sb-app .sact .del{height:52px;padding:0 18px;border-radius:26px;color:var(--hot);background:color-mix(in srgb,var(--hot) 11%,transparent);font-weight:750;display:flex;align-items:center;gap:6px}
#root #sb-app .sact .save{flex:1;height:52px;border-radius:26px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16px;display:flex;align-items:center;justify-content:center;gap:8px}
#sb-app pre.txt{margin:8px 0 0;padding:14px 16px;border-radius:16px;background:var(--paper);border:1.5px dashed var(--dash);font-size:13px;line-height:1.55;white-space:pre-wrap;color:var(--tx);user-select:text;-webkit-user-select:text;max-height:46vh;overflow:auto}
/* toast + fx */
#sb-app .toast{position:absolute;left:50%;bottom:28px;z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:48px;border-radius:24px;background:#2a0f1c;color:#fff2f6;font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.1);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#sb-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#sb-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:8px}
#root #sb-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.12);color:#ff8fb8;font-weight:800}
#root #sb-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#sb-app .rtl{display:none}
#sb-app.compact .scroll{padding:8px 8px 10px;display:flex;flex-direction:column}
#sb-app.compact .rcw{flex:1 0 auto;display:flex}
#sb-app.compact .rc{flex:1;display:flex;flex-direction:column}
#sb-app.compact .rdt{display:none}
#sb-app.compact .rtl{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-right:10px;letter-spacing:.04em}
#sb-app.compact .totr{flex:1 1 auto;flex-wrap:wrap;align-content:center;align-items:baseline;min-height:0}
#sb-app .csub{display:none}
#sb-app.compact .csub{display:block;flex:1 0 100%;text-align:right;font-size:12.5px;color:var(--mu);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app.compact .cpp{margin-top:10px}
#sb-app.compact .rnote.rex{display:block;margin-top:auto}
#sb-app.compact .hd,#sb-app.compact .ex,#sb-app.compact .mode,#sb-app.compact .full,#sb-app.compact .rnote,#sb-app.compact .tear{display:none}
#sb-app.compact .rc{border-radius:20px;padding:12px 14px 12px}
#sb-app.compact .rcw{margin:0}
#sb-app.compact .ln,#sb-app.compact .dash{display:none}
#sb-app.compact .rhd{margin-bottom:6px}
#sb-app.compact .tot{font-size:clamp(36px,13vw,52px)}
#sb-app.compact .bar{margin:10px 0 0}
#sb-app.compact .lg{display:none}
#sb-app .cpp{display:none}
#sb-app.compact .cpp{display:grid;grid-template-columns:1fr 1fr;gap:6px}
#sb-app .cpp div{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:14px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0}
#sb-app .cpp i{width:10px;height:10px;border-radius:5px;flex:none}
#sb-app .cpp span{flex:1;min-width:0;font-size:13px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .cpp b{font-size:14px;font-weight:800;white-space:nowrap}
@media (prefers-reduced-motion:reduce){#sb-app *{animation:none!important;transition:none!important}#sb-app.stag .pp,#sb-app.stag .it{opacity:1}}
</style>
<div class="scroll"></div>
<canvas class="fx"></canvas>
<div class="layer" role="dialog" aria-modal="true" aria-label="Edit"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); if (loaded) renderAll() }) || (() => {}))

  const scroller = app.querySelector('.scroll')
  const fx = app.querySelector('canvas.fx')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const grab = app.querySelector('.grab')
  const sbody = app.querySelector('.sbody')
  const toastEl = app.querySelector('.toast')

  scroller.innerHTML = `<div class="sk" style="height:44px;width:60%;margin:8px 0 14px"></div><div class="sk" style="height:300px;border-radius:22px"></div><div class="sk" style="height:48px;margin-top:18px"></div><div class="sk" style="height:220px;margin-top:22px;border-radius:22px"></div>`

  // ───────────────────────── state ─────────────────────────
  let bill = defBill()
  const people = new Map()
  const items = new Map()
  let loaded = false
  let details = ctx.state?.details !== false
  let C = null // last calculation

  // ───────────────────────── store ─────────────────────────
  let saveWarned = 0
  const warn = () => { if (Date.now() - saveWarned > 8000) { saveWarned = Date.now(); toast('Couldn’t save — check your connection') } }
  const put = (k, v) => { try { return Promise.resolve(ctx.store.put(k, v)).catch(warn) } catch { warn(); return Promise.resolve() } }
  const del = (k) => { try { return Promise.resolve(ctx.store.delete(k)).catch(warn) } catch { warn(); return Promise.resolve() } }
  let billT = 0
  const saveBill = (now) => {
    clearTimeout(billT)
    if (now) { billT = 0; return put('bill', bill) }
    billT = setTimeout(() => { billT = 0; put('bill', bill) }, 380)
  }
  const flush = () => { if (billT) saveBill(true) }
  cleanups.push(flush)
  const savePerson = (p) => put('person:' + p.id, p)
  const saveItem = (it) => put('item:' + it.id, it)

  const sortedPeople = () => [...people.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const sortedItems = () => [...items.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const nextOrder = (m) => Math.max(-1, ...[...m.values()].map((x) => x.order ?? 0)) + 1
  const hasSample = () => !!bill.sample || [...people.values()].some((p) => p.sample) || [...items.values()].some((i) => i.sample)

  function sampleSet() {
    const ids = SAMPLE_PEOPLE.map((_, i) => 'sp' + i + uid())
    const ps = SAMPLE_PEOPLE.map(([name, color], i) => ({ id: ids[i], name, color, weight: [1.5, 1, 1, 0.5][i], settled: i === 2, order: i, sample: true }))
    const its = SAMPLE_ITEMS.map(([name, price, who], i) => ({ id: 'si' + i + uid(), name, price, who: who.map((w) => ids[w]), order: i, sample: true }))
    const b = { title: 'Friday dinner at Lupa', currency: 'USD', mode: 'items', subtotal: 139, tax: 8.875, taxMode: 'pct', tipPct: 20, tipOn: 'pre', roundUp: false, payer: ids[0], sample: true }
    return { b, ps, its }
  }
  async function loadSample() {
    const { b, ps, its } = sampleSet()
    const old = [...people.keys()].map((id) => 'person:' + id).concat([...items.keys()].map((id) => 'item:' + id))
    people.clear(); items.clear()
    bill = b
    ps.forEach((p) => people.set(p.id, p)); its.forEach((it) => items.set(it.id, it))
    stagger = true; renderAll()
    await Promise.all([put('bill', b), ...ps.map(savePerson), ...its.map(saveItem), ...old.map(del)])
  }

  async function load() {
    try {
      const rows = await ctx.store.list()
      people.clear(); items.clear()
      let meta = null, b = null
      for (const r of rows || []) {
        const k = r?.key, v = r?.value
        if (!k || !v || typeof v !== 'object') continue
        if (k === 'bill') b = v
        else if (k === 'meta') meta = v
        else if (k.startsWith('person:') && v.id) people.set(v.id, { weight: 1, color: 0, settled: false, ...v })
        else if (k.startsWith('item:') && v.id) items.set(v.id, { who: [], price: 0, ...v, who: Array.isArray(v.who) ? v.who : [] })
      }
      if (!meta?.seeded) {
        const { b: sb, ps, its } = sampleSet()
        bill = sb
        ps.forEach((p) => people.set(p.id, p)); its.forEach((it) => items.set(it.id, it))
        put('meta', { seeded: true }); put('bill', sb); ps.forEach(savePerson); its.forEach(saveItem)
      } else {
        bill = { ...defBill(), ...(b || {}) }
        if (!CURS.includes(bill.currency)) bill.currency = 'USD'
        if (!people.size) {
          const fresh = [{ id: uid(), name: 'You', color: 5, weight: 1, settled: false, order: 0 }, { id: uid() + 'b', name: 'Friend', color: 2, weight: 1, settled: false, order: 1 }]
          fresh.forEach((p) => { people.set(p.id, p); savePerson(p) })
          if (!b) put('bill', bill)
        }
      }
      loaded = true
      stagger = true
      renderAll()
    } catch (e) {
      loaded = false
      scroller.innerHTML = `<div class="err"><b>Couldn’t open your bill</b><p>${esc(e?.message || 'Something went wrong.')}</p><button data-act="retry">Retry</button></div>`
    }
  }

  // ───────────────────────── the math ─────────────────────────
  function calc() {
    const P = sortedPeople()
    const unit = Math.pow(10, frac())
    const n = P.length
    const base = new Map(P.map((p) => [p.id, 0]))
    const mine = new Map(P.map((p) => [p.id, 0]))
    let sub = 0
    if (bill.mode === 'items') {
      for (const it of sortedItems()) {
        const price = Math.max(0, Number(it.price) || 0)
        sub += price
        let who = it.who.filter((id) => base.has(id))
        if (!who.length) who = P.map((p) => p.id)
        if (!who.length) continue
        who.forEach((id) => { base.set(id, base.get(id) + price / who.length); mine.set(id, mine.get(id) + 1) })
      }
    } else {
      sub = Math.max(0, Number(bill.subtotal) || 0)
      const ws = P.map((p) => (bill.mode === 'shares' ? Math.max(0, Number(p.weight) || 0) : 1))
      let tw = ws.reduce((a, b) => a + b, 0)
      P.forEach((p, i) => base.set(p.id, tw > 0 ? (sub * ws[i]) / tw : n ? sub / n : 0))
    }
    const tax = bill.taxMode === 'pct' ? (sub * (Number(bill.tax) || 0)) / 100 : Math.min(Number(bill.tax) || 0, 1e7)
    const tipBase = bill.tipOn === 'post' ? sub + tax : sub
    const tip = (tipBase * (Number(bill.tipPct) || 0)) / 100
    const exact = sub + tax + tip
    const totalC = Math.round(exact * unit)
    // largest-remainder: each share floors to the cent, the leftover cents go to the biggest fractions
    const raw = P.map((p) => (sub > 0 ? (base.get(p.id) / sub) * exact * unit : 0))
    const fl = raw.map(Math.floor)
    let left = totalC - fl.reduce((a, b) => a + b, 0)
    const order = raw.map((r, i) => [r - fl[i], i]).sort((a, b) => b[0] - a[0])
    for (let k = 0; left > 0 && k < order.length; k++, left--) fl[order[k][1]]++
    let cents = fl
    let extra = 0
    if (bill.roundUp && sub > 0) {
      const step = bill.currency === 'JPY' ? 100 : unit
      cents = fl.map((c) => (c > 0 ? Math.ceil(c / step) * step : 0))
      extra = cents.reduce((a, b) => a + b, 0) - totalC
    }
    const per = P.map((p, i) => {
      const b = base.get(p.id), r = sub > 0 ? b / sub : 0
      return { p, base: b, tax: tax * r, tip: tip * r, total: cents[i] / unit, items: mine.get(p.id), pct: totalC + extra > 0 ? cents[i] / (totalC + extra) : 0 }
    })
    const total = (totalC + extra) / unit
    const payer = bill.payer && people.has(bill.payer) ? people.get(bill.payer) : null
    const owed = per.filter((x) => (!payer || x.p.id !== payer.id) && x.total > 0)
    const settledN = owed.filter((x) => x.p.settled).length
    const toCollect = owed.filter((x) => !x.p.settled).reduce((a, x) => a + x.total, 0)
    return { sub, tax, tip, extra: extra / unit, total, per, payer, owed, settledN, toCollect, tipEff: sub > 0 ? ((tip + extra / unit) / tipBase) * 100 : 0 }
  }

  // ───────────────────────── render ─────────────────────────
  let stagger = false
  let shownTotal = null
  const taxLabel = () => (bill.taxMode === 'pct' ? `Tax <em>${nf.format(Number(bill.tax) || 0)}%</em>` : 'Tax')
  function amtIn(v) { const n = Number(v) || 0; return Number.isInteger(n) || bill.currency === 'JPY' ? String(n) : n.toFixed(2) }
  function receiptHTML() {
    const c = C
    const cnt = c.per.length
    const line = (k, v, cls = '') => `<div class="ln mono ${cls}"><span class="k">${k}</span><span class="dots"></span><span class="v">${v}</span></div>`
    const segs = c.total > 0 ? c.per.filter((x) => x.total > 0).map((x) => `<i style="flex-grow:${x.total};background:${pc(x.p.color)}" title="${esc(x.p.name)}"></i>`).join('') : ''
    const lg = c.per.filter((x) => x.total > 0).map((x) => `<span><i style="background:${pc(x.p.color)}"></i>${esc(x.p.name)} ${Math.round(x.pct * 100)}%</span>`).join('')
    const avg = cnt ? c.total / cnt : 0
    const cpp = c.per.filter((x) => x.total > 0).sort((a, b) => b.total - a.total).slice(0, 4).map((x) => `<div><i style="background:${pc(x.p.color)}"></i><span>${esc(x.p.name)}</span><b>${money(x.total)}</b></div>`).join('')
    return `<div class="rc">
  <div class="rhd mono"><span class="rdt">${esc(fmtDate.format(new Date()))}</span><span class="rtl">${esc(bill.title || 'Bill')}</span><span>${cnt} ${cnt === 1 ? 'person' : 'people'}</span></div>
  <div class="dash"></div>
  ${line(bill.mode === 'items' ? `Subtotal <em>${items.size} item${items.size === 1 ? '' : 's'}</em>` : 'Subtotal', money(c.sub))}
  ${line(taxLabel(), money(c.tax))}
  ${line(`Tip <em>${nf.format(Number(bill.tipPct) || 0)}%${bill.tipOn === 'post' ? ' after tax' : ''}</em>`, money(c.tip))}
  ${c.extra > 0 ? line('Round-up', '+' + money(c.extra), 'plus') : ''}
  <div class="dash"></div>
  <div class="totr"><span class="k mono">TOTAL</span><span class="tot" data-tot>${money(shownTotal ?? c.total)}</span>${c.total > 0 ? `<span class="csub mono">incl. tax ${money(c.tax)} · tip ${money(c.tip + c.extra)}</span>` : ''}</div>
  <div class="bar">${segs}</div>
  ${c.total > 0 ? `<div class="lg">${lg}</div>` : `<div class="rnote rex">Type the bill amount below, or <button data-act="example">try an example</button></div>`}
  <div class="cpp">${cpp}</div>
  ${c.total > 0 && cnt > 1 ? `<div class="rnote mono">${bill.mode === 'even' ? `${money(avg)} each` : `avg ${money(avg)} per person`}</div>` : ''}
</div><div class="tear"></div>`
  }
  function personSub(x) {
    const c = C
    if (c.payer && x.p.id === c.payer.id) return `Gets back ${money(c.owed.reduce((a, y) => a + y.total, 0))}`
    const bits = []
    if (c.payer && x.total > 0) bits.push(x.p.settled ? `Paid ${esc(c.payer.name)}` : `Owes ${esc(c.payer.name)}`)
    if (bill.mode === 'items') bits.push(x.items ? `${nf.format(x.items)} item${x.items === 1 ? '' : 's'}` : 'Nothing yet')
    else if (bill.mode === 'shares') { if (!c.payer || !x.total) bits.push(shareTxt(Number(x.p.weight) || 0)) }
    else if (!c.payer) bits.push('Even share')
    return bits.join(' · ')
  }
  function peopleHTML() {
    const c = C
    const rows = c.per.map((x, i) => {
      const isPayer = c.payer && x.p.id === c.payer.id
      const canCheck = !isPayer && x.total > 0
      const shares = bill.mode === 'shares'
      const stp = shares ? `<div class="stp"><button data-w="-" data-id="${x.p.id}" aria-label="Fewer shares for ${esc(x.p.name)}">${ic(I.minus)}</button><output>${Number(x.p.weight) ? esc(shareTxt(Number(x.p.weight)).replace(/ shares?$/, '')) : '0'}</output><button data-w="+" data-id="${x.p.id}" aria-label="More shares for ${esc(x.p.name)}">${ic(I.plus)}</button></div>` : ''
      const det = shares
        ? `<span>${Number(x.p.weight) ? `${Number(x.p.weight) === 1 ? 'share' : 'shares'} · ${Math.round(x.pct * 100)}%` : 'on the house'}</span>`
        : details && x.total > 0 ? `<span>food ${money(x.base)} · tax ${money(x.tax)} · tip ${money(x.tip)}</span>` : ''
      return `<div class="pp${x.p.settled && canCheck ? ' done' : ''}" style="--i:${i};--c:${pc(x.p.color)}">
  <div class="pr"><button class="pi" data-person="${x.p.id}"><span class="av">${esc(initial(x.p.name))}</span><span class="pt"><b>${esc(x.p.name)}${isPayer ? '<span class="tag">Paid bill</span>' : ''}</b><small>${personSub(x)}</small></span></button>
  <span class="pa">${money(x.total)}</span>
  ${canCheck ? `<button class="ck${x.p.settled ? ' on' : ''}" data-settle="${x.p.id}" aria-label="${x.p.settled ? 'Mark as not paid' : 'Mark as paid'}">${ic(I.check)}</button>` : '<span class="ckgap"></span>'}</div>
  ${stp || det ? `<div class="pd">${stp}${det}</div>` : ''}
</div>`
    }).join('')
    return `${rows || '<div class="empty"><b>Who’s eating?</b><p>Add the people sharing this bill.</p></div>'}<button class="addr" data-act="add-person">${ic(I.plus)}Add person</button>`
  }
  function peopleHead() {
    const c = C
    if (!c.owed.length) return ''
    if (c.settledN === c.owed.length) return '<b>Everyone has paid</b>'
    return `${c.settledN} of ${c.owed.length} paid · ${money(c.toCollect)} to go`
  }
  function itemsHTML() {
    const P = sortedPeople()
    const rows = sortedItems().map((it, i) => {
      let who = it.who.filter((id) => people.has(id))
      const all = !who.length || who.length === P.length
      if (!who.length) who = P.map((p) => p.id)
      const dots = who.slice(0, 6).map((id) => { const p = people.get(id); return `<i style="background:${pc(p.color)}">${esc(initial(p.name))}</i>` }).join('')
      const lab = all ? 'Everyone' : who.length === 1 ? esc(people.get(who[0]).name) : `${who.length} people · ${money((Number(it.price) || 0) / who.length)} each`
      return `<button class="it" data-item="${it.id}" style="--i:${i}"><span class="in2"><b>${esc(it.name)}</b><span class="who">${dots}<em>${lab}</em></span></span><span class="ip mono">${money(Number(it.price) || 0)}</span></button>`
    }).join('')
    return `${rows || '<div class="empty"><b>What did you order?</b><p>Add each dish and tap who shared it.</p></div>'}<button class="addr" data-act="add-item">${ic(I.plus)}Add item</button>`
  }
  const taxSub = () => (bill.taxMode === 'pct' ? `Adds ${money(C.tax)}` : 'Amount from the receipt')
  function tipLabel() {
    const c = C
    return `${nf.format(Number(bill.tipPct) || 0)}% · ${money(c.tip)}`
  }
  function renderAll() {
    if (!loaded) return
    C = calc()
    const st = scroller.scrollTop
    app.classList.toggle('stag', stagger && !reduced)
    const tipP = Number(bill.tipPct) || 0
    const amtCard = bill.mode === 'items'
      ? `<div class="row-l full"><h2>Items</h2><span>${money(C.sub)} before tax</span></div><div class="card full" data-items>${itemsHTML()}</div>`
      : `<div class="row-l full"><h2>Bill</h2><span>Before tax &amp; tip</span></div>
<label class="card amt full"><span class="cs">${esc(sym())}</span><input class="big mono" data-f="subtotal" inputmode="decimal" enterkeyhint="done" autocomplete="off" placeholder="0.00" value="${bill.subtotal ? esc(amtIn(bill.subtotal)) : ''}" aria-label="Bill amount before tax and tip"><small>${bill.mode === 'shares' ? 'split by<br>shares' : 'split<br>evenly'}</small></label>`
    scroller.innerHTML = `
<div class="hd"><div class="t"><div class="eyebrow">Split the bill</div><button class="ttl" data-act="settings">${esc(bill.title || 'Bill')}</button></div><button class="rbtn" data-act="settings" aria-label="Settings">${ic(I.gear)}</button></div>
${hasSample() ? `<div class="ex"><span><b>Example dinner.</b> Play with it, then clear it for your own bill.</span><button data-act="clear-ex">Clear</button></div>` : ''}
<div class="rcw" data-rc>${receiptHTML()}</div>
<div class="mode"><div class="seg" role="tablist">${[['even', 'Even'], ['shares', 'Shares'], ['items', 'By item']].map(([k, l]) => `<button role="tab" data-mode="${k}" class="${bill.mode === k ? 'on' : ''}" aria-selected="${bill.mode === k}">${l}</button>`).join('')}</div>
<div class="mhint">${bill.mode === 'even' ? 'Everyone pays the same.' : bill.mode === 'shares' ? 'Give someone 2 shares, ½ or 0 — the bill follows.' : 'Each dish is split between the people who had it.'}</div></div>
${amtCard}
<div class="row-l full"><h2>Tip &amp; tax</h2></div>
<div class="card full">
  <div class="tip"><div class="tiph"><b>Tip</b><span data-tipl>${tipLabel()}</span></div>
  <div class="chips">${[0, 15, 18, 20, 25].map((t) => `<button class="chip${tipP === t ? ' on' : ''}" data-tip="${t}">${t ? t + '%' : 'None'}</button>`).join('')}</div>
  <input type="range" min="0" max="35" step="1" value="${Math.min(35, tipP)}" data-f="tip" style="--p:${(Math.min(35, tipP) / 35) * 100}%" aria-label="Tip percent"></div>
  <div class="opt"><div class="ol"><b>Tax</b><small data-taxl>${taxSub()}</small></div>
    <input class="sm mono" data-f="tax" inputmode="decimal" autocomplete="off" placeholder="0" value="${bill.tax ? esc(bill.taxMode === 'amt' ? amtIn(bill.tax) : String(bill.tax)) : ''}" aria-label="Tax">
    <div class="mini"><button data-taxm="pct" class="${bill.taxMode === 'pct' ? 'on' : ''}">%</button><button data-taxm="amt" class="${bill.taxMode === 'amt' ? 'on' : ''}">${esc(sym())}</button></div></div>
  <div class="opt"><div class="ol"><b>Round up each share</b><small>${bill.roundUp ? `Extra ${money(C.extra)} goes to the tip` : 'No more digging for coins'}</small></div><button class="sw${bill.roundUp ? ' on' : ''}" data-act="round" role="switch" aria-checked="${!!bill.roundUp}" aria-label="Round up each share"></button></div>
</div>
<div class="row-l full"><h2>People</h2><span data-ph>${peopleHead()}</span></div>
<div class="card full" data-people>${peopleHTML()}</div>
<div class="acts full"><button class="pri" data-act="share">${ic(I.share)}Share the split</button><button class="sec" data-act="new">${ic(I.fresh)}New</button></div>
<div class="foot full">Tap a person to rename them or mark who paid the bill. Shares add up to the total, to the cent.</div>`
    scroller.scrollTop = st
    stagger = false
    if (shownTotal == null) shownTotal = C.total
    tweenTotal()
  }
  // numbers-only refresh: keeps focus in the amount/tax fields and the tip slider mid-drag
  function updateLive() {
    if (!loaded) return
    C = calc()
    app.classList.remove('stag')
    const rc = scroller.querySelector('[data-rc]'); if (rc) rc.innerHTML = receiptHTML()
    const pp = scroller.querySelector('[data-people]'); if (pp) pp.innerHTML = peopleHTML()
    const ph = scroller.querySelector('[data-ph]'); if (ph) ph.innerHTML = peopleHead()
    const tl = scroller.querySelector('[data-tipl]'); if (tl) tl.textContent = tipLabel()
    const xl = scroller.querySelector('[data-taxl]'); if (xl) xl.textContent = taxSub()
    const rs = scroller.querySelector('[data-act=round]')?.parentElement?.querySelector('small'); if (rs) rs.textContent = bill.roundUp ? `Extra ${money(C.extra)} goes to the tip` : 'No more digging for coins'
    const it = scroller.querySelector('[data-items]'); if (it) it.innerHTML = itemsHTML()
    tweenTotal()
  }

  // ───────────────────────── animation (one rAF loop: total tween + confetti) ─────────────────────────
  let raf = 0
  let tw = null
  const parts = []
  let fxCtx = null
  function tweenTotal() {
    const to = C.total
    if (shownTotal == null || reduced || ctx.paused || Math.abs(to - shownTotal) < 0.005) {
      shownTotal = to; setTot(to); tw = null; return
    }
    tw = { from: shownTotal, to, t0: performance.now(), d: 420 }
    kick()
    clearTimeout(twFallback)
    twFallback = setTimeout(() => { if (tw) { shownTotal = tw.to; setTot(tw.to); tw = null } }, 700)
  }
  let twFallback = 0
  cleanups.push(() => clearTimeout(twFallback))
  const setTot = (v) => { const el = scroller.querySelector('[data-tot]'); if (el) el.textContent = money(v) }
  function burst(x, y) {
    if (reduced) return
    const r = app.getBoundingClientRect()
    const cols = PCOL.map((c) => (dark ? c.d : c.l))
    for (let i = 0; i < 90; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2, s = 5 + Math.random() * 8
      parts.push({ x: x - r.left, y: y - r.top, vx: Math.cos(a) * s, vy: Math.sin(a) * s, w: 5 + Math.random() * 5, h: 8 + Math.random() * 6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: cols[i % cols.length], life: 0, max: 70 + Math.random() * 40 })
    }
    kick()
  }
  function sizeFx() {
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const w = app.clientWidth, h = app.clientHeight
    if (fx.width !== Math.round(w * dpr) || fx.height !== Math.round(h * dpr)) { fx.width = Math.round(w * dpr); fx.height = Math.round(h * dpr) }
    fxCtx = fx.getContext('2d'); fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }
  function loop(now) {
    raf = 0
    if (ctx.paused) return
    if (tw) {
      const k = Math.min(1, (now - tw.t0) / tw.d), e = 1 - Math.pow(1 - k, 3)
      shownTotal = tw.from + (tw.to - tw.from) * e
      setTot(shownTotal)
      if (k >= 1) { shownTotal = tw.to; tw = null }
    }
    if (parts.length || fxCtx) {
      if (!fxCtx) sizeFx()
      fxCtx.clearRect(0, 0, app.clientWidth, app.clientHeight)
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]
        p.vy += 0.32; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life++
        if (p.life > p.max || p.y > app.clientHeight + 20) { parts.splice(i, 1); continue }
        fxCtx.save(); fxCtx.globalAlpha = Math.min(1, (p.max - p.life) / 20); fxCtx.translate(p.x, p.y); fxCtx.rotate(p.rot)
        fxCtx.fillStyle = p.c; fxCtx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot * 1.7))); fxCtx.restore()
      }
      if (!parts.length) { fxCtx.clearRect(0, 0, app.clientWidth, app.clientHeight); fxCtx = null }
    }
    if (tw || parts.length) raf = requestAnimationFrame(loop)
  }
  function kick() { if (!raf && !ctx.paused && (tw || parts.length)) { if (parts.length) sizeFx(); raf = requestAnimationFrame(loop) } }
  const stopLoop = () => { if (raf) cancelAnimationFrame(raf); raf = 0 }
  cleanups.push(stopLoop)
  cleanups.push(ctx.onPause?.(() => {
    stopLoop(); flush()
    if (tw) { shownTotal = tw.to; setTot(tw.to); tw = null }
    parts.length = 0; if (fxCtx) { fxCtx.clearRect(0, 0, app.clientWidth, app.clientHeight); fxCtx = null }
  }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { if (loaded) updateLive() }) || (() => {}))

  // ───────────────────────── actions ─────────────────────────
  const setBill = (patch, live) => { bill = { ...bill, ...patch }; saveBill(); live ? updateLive() : renderAll() }
  function setMode(m) {
    if (m === bill.mode) return
    const patch = { mode: m }
    if (m !== 'items' && !bill.subtotal && items.size) patch.subtotal = Math.round(sortedItems().reduce((a, i) => a + (Number(i.price) || 0), 0) * 100) / 100
    stagger = true
    setBill(patch)
  }
  function toggleSettle(id, btn) {
    const p = people.get(id); if (!p) return
    const before = C ? C.settledN === C.owed.length : false
    const np = { ...p, settled: !p.settled }
    people.set(id, np); savePerson(np)
    updateLive()
    const after = C.settledN === C.owed.length && C.owed.length > 0
    if (after && !before && np.settled) {
      const r = btn?.getBoundingClientRect?.()
      burst(r ? r.left + r.width / 2 : app.clientWidth / 2, r ? r.top : app.clientHeight / 2)
      toast('Everyone has paid — all square!')
    }
  }
  function stepWeight(id, d) {
    const p = people.get(id); if (!p) return
    const w = Math.max(0, Math.min(10, (Number(p.weight) || 0) + d * 0.5))
    if (w === p.weight) return
    const np = { ...p, weight: w }; people.set(id, np); savePerson(np); updateLive()
  }
  async function clearExamples() {
    const snap = { bill: { ...bill }, people: [...people.values()], items: [...items.values()] }
    const sp = [...people.values()].filter((p) => p.sample), si = [...items.values()].filter((i) => i.sample)
    sp.forEach((p) => people.delete(p.id)); si.forEach((i) => items.delete(i.id))
    bill = { ...defBill(), currency: bill.currency }
    if (!people.size) [{ id: uid(), name: 'You', color: 5, weight: 1, settled: false, order: 0 }, { id: uid() + 'b', name: 'Friend', color: 2, weight: 1, settled: false, order: 1 }].forEach((p) => { people.set(p.id, p); savePerson(p) })
    shownTotal = null; stagger = true
    renderAll()
    toast('Example cleared', () => restore(snap))
    await Promise.all([put('bill', bill), ...sp.map((p) => del('person:' + p.id)), ...si.map((i) => del('item:' + i.id))])
  }
  function restore(snap) {
    const curP = [...people.keys()], curI = [...items.keys()]
    people.clear(); items.clear()
    snap.people.forEach((p) => people.set(p.id, p)); snap.items.forEach((i) => items.set(i.id, i))
    bill = snap.bill
    curP.filter((id) => !people.has(id)).forEach((id) => del('person:' + id))
    curI.filter((id) => !items.has(id)).forEach((id) => del('item:' + id))
    put('bill', bill); snap.people.forEach(savePerson); snap.items.forEach(saveItem)
    stagger = true; renderAll()
  }
  function newBill() {
    const snap = { bill: { ...bill }, people: [...people.values()], items: [...items.values()] }
    const its = [...items.values()]
    items.clear()
    for (const p of people.values()) if (p.settled || p.sample) { const np = { ...p, settled: false }; delete np.sample; people.set(p.id, np); savePerson(np) }
    bill = { ...defBill(), currency: bill.currency, mode: bill.mode === 'items' ? 'items' : bill.mode, taxMode: bill.taxMode, tax: bill.tax, tipPct: bill.tipPct, tipOn: bill.tipOn, roundUp: bill.roundUp }
    its.forEach((i) => del('item:' + i.id))
    put('bill', bill)
    shownTotal = null; stagger = true
    renderAll(); scroller.scrollTop = 0
    toast('Fresh bill, same group', () => restore(snap))
  }
  function shareText() {
    const c = C
    const L = [`${bill.title || 'Bill'} — ${money(c.total)}`]
    L.push(`Subtotal ${money(c.sub)} · Tax ${money(c.tax)}`, `Tip ${nf.format(Number(bill.tipPct) || 0)}% ${money(c.tip)}${c.extra > 0 ? ` · Round-up ${money(c.extra)}` : ''}`)
    L.push('')
    const w = Math.max(...c.per.map((x) => x.p.name.length), 4)
    c.per.forEach((x) => {
      const isPayer = c.payer && c.payer.id === x.p.id
      L.push(`${x.p.name.padEnd(w)}  ${money(x.total).padStart(10)}${isPayer ? '  paid the bill' : x.p.settled && c.payer ? '  ✓ paid back' : ''}`)
    })
    if (c.payer && c.owed.length) L.push('', c.settledN === c.owed.length ? 'Everyone has paid back — all square.' : `${c.payer.name} paid the bill — please send your share to ${c.payer.name}.`)
    return L.join('\n')
  }

  // ───────────────────────── sheets ─────────────────────────
  let sheet = null
  function openSheet(kind, html, data = {}) {
    sheet = { kind, ...data }
    sbody.innerHTML = html
    sbody.scrollTop = 0
    panel.style.transform = ''
    layer.classList.add('show')
    requestAnimationFrame(() => requestAnimationFrame(() => layer.classList.add('open')))
    setTimeout(() => layer.classList.add('open'), 60)
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    try { document.activeElement?.blur?.() } catch {}
    layer.classList.remove('open')
    panel.style.transform = ''
    const k = sheet; sheet = null
    setTimeout(() => { if (!sheet) { layer.classList.remove('show'); sbody.innerHTML = '' } }, 320)
    return k
  }
  const head = (t) => `<div class="shd"><b>${t}</b><button data-s="close" aria-label="Close">${ic(I.x)}</button></div>`
  function openPerson(id) {
    const p = id ? people.get(id) : null
    const used = new Set([...people.values()].map((x) => x.color))
    const color = p ? p.color : [0, 1, 2, 3, 4, 5, 6, 7].find((c) => !used.has(c)) ?? people.size % 8
    const taken = new Set([...people.values()].map((x) => x.name.toLowerCase()))
    const quick = QUICK_NAMES.filter((n) => !taken.has(n.toLowerCase())).slice(0, 6)
    const isPayer = !!p && bill.payer === p.id
    openSheet('person', `${head(p ? 'Edit person' : 'Add person')}
<div class="lbl">Name</div><input class="in" data-f="name" maxlength="28" autocomplete="off" enterkeyhint="done" placeholder="Name" value="${esc(p?.name || '')}">
${p ? '' : `<div class="chips" style="margin-top:10px">${quick.map((n) => `<button class="chip" data-qn="${esc(n)}">${esc(n)}</button>`).join('')}</div>`}
<div class="lbl">Color</div><div class="chips">${PCOL.map((_, i) => `<button class="chip cc${i === color ? ' on' : ''}" data-col="${i}" aria-label="Color ${i + 1}" style="width:44px;padding:0"><i style="background:${pc(i)};width:18px;height:18px"></i></button>`).join('')}</div>
<div class="lbl">Shares</div><div class="bigstp"><button data-s="wdec" aria-label="Fewer">${ic(I.minus)}</button><output data-f="w">${shareTxt(p ? Number(p.weight) || 0 : 1)}</output><button data-s="winc" aria-label="More">${ic(I.plus)}</button></div>
<div class="sinfo">${bill.mode === 'shares' ? 'Used now: the bill follows everyone’s shares.' : 'Used in <b>Shares</b> mode — 2 for a double appetite, 0 for a birthday treat.'}</div>
<div class="swrow"><div><b>Paid the whole bill</b><small>Everyone else owes this person</small></div><button class="sw${isPayer ? ' on' : ''}" data-s="payer" role="switch" aria-checked="${isPayer}" aria-label="Paid the whole bill"></button></div>
<div class="sact">${p ? `<button class="del" data-s="delete">${ic(I.trash)}Remove</button>` : ''}<button class="save" data-s="save-person">${p ? 'Save' : 'Add'}</button></div>`, { id: p?.id || null, color, weight: p ? Number(p.weight) || 0 : 1, payer: isPayer })
    if (!p) setTimeout(() => { try { sbody.querySelector('[data-f=name]')?.focus({ preventScroll: true }) } catch {} }, 350)
  }
  function savePersonSheet() {
    const s = sheet
    const name = sbody.querySelector('[data-f=name]').value.trim() || `Person ${people.size + (s.id ? 0 : 1)}`
    const prev = s.id ? people.get(s.id) : null
    const p = prev ? { ...prev, name, color: s.color, weight: s.weight } : { id: uid(), name, color: s.color, weight: s.weight, settled: false, order: nextOrder(people) }
    people.set(p.id, p); savePerson(p)
    if (s.payer && bill.payer !== p.id) setBill({ payer: p.id }, true)
    else if (!s.payer && bill.payer === p.id) setBill({ payer: null }, true)
    closeSheet()
    renderAll()
  }
  function removePerson(id) {
    const p = people.get(id); if (!p) return
    const wasPayer = bill.payer === id
    people.delete(id); del('person:' + id)
    if (wasPayer) { bill = { ...bill, payer: null }; saveBill() }
    renderAll()
    toast(`${p.name} removed`, () => { people.set(p.id, p); savePerson(p); if (wasPayer) { bill = { ...bill, payer: p.id }; saveBill() } renderAll() })
  }
  function openItem(id) {
    const it = id ? items.get(id) : null
    const who = new Set((it?.who || []).filter((x) => people.has(x)))
    openSheet('item', `${head(it ? 'Edit item' : 'Add item')}
<div class="lbl">What</div><input class="in" data-f="iname" maxlength="40" autocomplete="off" enterkeyhint="next" placeholder="e.g. Pad thai" value="${esc(it?.name || '')}">
<div class="lbl">Price</div><div class="rrow"><input class="in mono" data-f="iprice" inputmode="decimal" autocomplete="off" enterkeyhint="done" placeholder="0.00" value="${it ? esc(amtIn(it.price)) : ''}"></div>
<div class="lbl">Shared by</div><div class="chips" data-who>${whoChips(who)}</div>
<div class="sinfo" data-wi></div>
<div class="sact">${it ? `<button class="del" data-s="delete-item">${ic(I.trash)}Delete</button>` : ''}<button class="save" data-s="save-item">${it ? 'Save' : 'Add item'}</button></div>`, { id: it?.id || null, who })
    whoInfo()
    if (!it) setTimeout(() => { try { sbody.querySelector('[data-f=iname]')?.focus({ preventScroll: true }) } catch {} }, 350)
  }
  const dotOrCheck = (p, on) => (on ? ic(I.check, 'cki') : `<i style="background:${pc(p.color)}"></i>`)
  function whoChips(who) {
    const P = sortedPeople()
    return `<button class="chip${!who.size ? ' on' : ''}" data-all="1">Everyone</button>` + P.map((p) => `<button class="chip${who.has(p.id) ? ' on' : ''}" data-wp="${p.id}">${dotOrCheck(p, who.has(p.id))}${esc(p.name)}</button>`).join('')
  }
  function whoInfo() {
    const el = sbody.querySelector('[data-wi]'); if (!el || !sheet) return
    const price = parseAmt(sbody.querySelector('[data-f=iprice]')?.value)
    const n = sheet.who.size || people.size
    el.innerHTML = price > 0 && n ? `<b>${money(price / n)}</b> each for ${n} ${n === 1 ? 'person' : 'people'}, before tax and tip.` : 'Leave it on Everyone for shared plates.'
  }
  function saveItemSheet() {
    const s = sheet
    const name = sbody.querySelector('[data-f=iname]').value.trim() || 'Item'
    const price = Math.round(parseAmt(sbody.querySelector('[data-f=iprice]').value) * 100) / 100
    if (!(price > 0)) { const f = sbody.querySelector('[data-f=iprice]'); f.focus(); f.style.borderColor = 'var(--hot)'; return }
    const prev = s.id ? items.get(s.id) : null
    const P = sortedPeople()
    const who = s.who.size === P.length ? [] : [...s.who]
    const it = prev ? { ...prev, name, price, who } : { id: uid(), name, price, who, order: nextOrder(items) }
    items.set(it.id, it); saveItem(it)
    closeSheet(); renderAll()
  }
  function removeItem(id) {
    const it = items.get(id); if (!it) return
    items.delete(id); del('item:' + id); renderAll()
    toast(`${it.name} deleted`, () => { items.set(it.id, it); saveItem(it); renderAll() })
  }
  function openSettings() {
    openSheet('settings', `${head('Bill settings')}
<div class="lbl">Name</div><input class="in" data-f="title" maxlength="40" autocomplete="off" enterkeyhint="done" placeholder="Dinner" value="${esc(bill.title || '')}">
<div class="lbl">Currency</div><div class="chips">${CURS.map((c) => `<button class="chip${bill.currency === c ? ' on' : ''}" data-cur="${c}">${c}</button>`).join('')}</div>
<div class="lbl">Tip is calculated on</div><div class="seg"><button data-on="pre" class="${bill.tipOn !== 'post' ? 'on' : ''}">Before tax</button><button data-on="post" class="${bill.tipOn === 'post' ? 'on' : ''}">After tax</button></div>
<div class="lbl">Who paid the bill</div><div class="chips"><button class="chip${!bill.payer ? ' on' : ''}" data-py="">Not yet</button>${sortedPeople().map((p) => `<button class="chip${bill.payer === p.id ? ' on' : ''}" data-py="${p.id}" data-c="${p.color}">${dotOrCheck(p, bill.payer === p.id)}${esc(p.name)}</button>`).join('')}</div>
<div class="lbl">Breakdown</div><div class="swrow" style="margin-top:0"><div><b>Show food, tax and tip</b><small>Under each person’s name</small></div><button class="sw${details ? ' on' : ''}" data-s="details" role="switch" aria-checked="${details}" aria-label="Show breakdown"></button></div>
<div class="sact"><button class="save" data-s="save-settings">Done</button></div>`, { currency: bill.currency, tipOn: bill.tipOn, payer: bill.payer || null, details })
  }
  function saveSettings() {
    const s = sheet
    const title = sbody.querySelector('[data-f=title]').value.trim() || 'Dinner'
    if (s.details !== details) { details = s.details; try { ctx.setState?.({ details }) } catch {} }
    if (s.currency !== bill.currency) shownTotal = null
    closeSheet()
    setBill({ title, currency: s.currency, tipOn: s.tipOn, payer: s.payer })
  }
  function openShare() {
    const txt = shareText()
    openSheet('share', `${head('Share the split')}<pre class="txt mono">${esc(txt)}</pre>
<div class="sact"><button class="save" data-s="copy">${ic(I.copy)}Copy text</button></div>`, { txt })
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true } catch {}
    try {
      const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:absolute;left:-9999px;top:0'
      app.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok
    } catch { return false }
  }

  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !sheet) return
    const s = sheet
    if (b.dataset.qn) { sbody.querySelector('[data-f=name]').value = b.dataset.qn; sbody.querySelectorAll('[data-qn]').forEach((x) => x.classList.toggle('on', x === b)); return }
    if (b.dataset.col != null) { s.color = Number(b.dataset.col); sbody.querySelectorAll('[data-col]').forEach((x) => x.classList.toggle('on', x === b)); return }
    if (b.dataset.all) { s.who = new Set(); sbody.querySelector('[data-who]').innerHTML = whoChips(s.who); whoInfo(); return }
    if (b.dataset.wp) {
      const id = b.dataset.wp
      s.who.has(id) ? s.who.delete(id) : s.who.add(id)
      if (s.who.size === people.size) s.who = new Set()
      sbody.querySelector('[data-who]').innerHTML = whoChips(s.who); whoInfo(); return
    }
    if (b.dataset.cur) { s.currency = b.dataset.cur; sbody.querySelectorAll('[data-cur]').forEach((x) => x.classList.toggle('on', x === b)); return }
    if (b.dataset.on) { s.tipOn = b.dataset.on; sbody.querySelectorAll('[data-on]').forEach((x) => x.classList.toggle('on', x === b)); return }
    if (b.dataset.py != null) { s.payer = b.dataset.py || null; sbody.querySelectorAll('[data-py]').forEach((x) => { x.classList.toggle('on', x === b); const p = people.get(x.dataset.py); if (p) x.firstElementChild.outerHTML = dotOrCheck(p, x === b) }); return }
    const a = b.dataset.s
    if (a === 'close') closeSheet()
    else if (a === 'wdec' || a === 'winc') { s.weight = Math.max(0, Math.min(10, s.weight + (a === 'winc' ? 0.5 : -0.5))); sbody.querySelector('[data-f=w]').textContent = shareTxt(s.weight) }
    else if (a === 'payer') { s.payer = !s.payer; b.classList.toggle('on', s.payer); b.setAttribute('aria-checked', String(s.payer)) }
    else if (a === 'details') { s.details = !s.details; b.classList.toggle('on', s.details); b.setAttribute('aria-checked', String(s.details)) }
    else if (a === 'save-person') savePersonSheet()
    else if (a === 'delete') { const id = s.id; closeSheet(); removePerson(id) }
    else if (a === 'save-item') saveItemSheet()
    else if (a === 'delete-item') { const id = s.id; closeSheet(); removeItem(id) }
    else if (a === 'save-settings') saveSettings()
    else if (a === 'copy') copyText(s.txt).then((ok) => { toast(ok ? 'Copied — paste it in your group chat' : 'Select the text to copy it'); if (ok) closeSheet() })
  })
  sbody.addEventListener('input', (e) => { if (e.target.dataset?.f === 'iprice') { e.target.style.borderColor = ''; whoInfo() } })
  sbody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !sheet) return
    const f = e.target.dataset?.f
    if (f === 'iname') { e.preventDefault(); sbody.querySelector('[data-f=iprice]')?.focus() }
    else if (f === 'iprice') { e.preventDefault(); saveItemSheet() }
    else if (f === 'name') { e.preventDefault(); savePersonSheet() }
    else if (f === 'title') { e.preventDefault(); saveSettings() }
  })
  let scrimDown = false
  const scrim = layer.querySelector('.scrim')
  scrim.addEventListener('pointerdown', () => { scrimDown = true })
  scrim.addEventListener('click', () => { if (!scrimDown) return; scrimDown = false; closeSheet() })
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to the top
  let drag = null
  function dragStart(e, fromBody) {
    if (fromBody && (sbody.scrollTop > 0 || e.target.closest('input,.seg,.chips,button,pre'))) return
    drag = { y: e.clientY, dy: 0, t: performance.now(), id: e.pointerId, fromBody, active: !fromBody }
    if (!fromBody) { panel.classList.add('drag'); try { grab.setPointerCapture(e.pointerId) } catch {} }
  }
  function dragMove(e) {
    if (!drag || e.pointerId !== drag.id) return
    drag.dy = Math.max(0, e.clientY - drag.y)
    if (drag.fromBody && !drag.active) {
      if (drag.dy > 12) { drag.active = true; panel.classList.add('drag'); drag.y = e.clientY; drag.dy = 0 } else return
    }
    panel.style.transform = `translateY(${drag.dy}px)`
  }
  function dragEnd() {
    if (!drag) return
    const d = drag; drag = null
    panel.classList.remove('drag')
    if (!d.active) return
    const v = d.dy / Math.max(1, performance.now() - d.t)
    if (d.dy > 110 || (v > 0.6 && d.dy > 30)) closeSheet()
    else panel.style.transform = ''
  }
  grab.addEventListener('pointerdown', (e) => dragStart(e, false))
  sbody.addEventListener('pointerdown', (e) => dragStart(e, true))
  panel.addEventListener('pointermove', dragMove)
  panel.addEventListener('pointerup', dragEnd)
  panel.addEventListener('pointercancel', dragEnd)
  const onKey = (e) => { if (e.key === 'Escape' && layer.classList.contains('show')) closeSheet() }
  document.addEventListener('keydown', onKey)
  cleanups.push(() => document.removeEventListener('keydown', onKey))

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    clearTimeout(toastT)
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.querySelector('button').style.display = undo ? '' : 'none'
    toastEl.classList.add('on')
    toastT = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 4500 : 2400)
  }
  toastEl.querySelector('button').addEventListener('click', () => {
    const f = undoFn; undoFn = null
    clearTimeout(toastT); toastEl.classList.remove('on')
    if (f) f()
  })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── main events ─────────────────────────
  scroller.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return
    if (b.dataset.act === 'retry') { scroller.innerHTML = '<div class="sk" style="height:300px;border-radius:22px;margin-top:40px"></div>'; load(); return }
    if (!loaded) return
    if (b.dataset.mode) return setMode(b.dataset.mode)
    if (b.dataset.tip != null) {
      const t = Number(b.dataset.tip)
      bill = { ...bill, tipPct: t }; saveBill()
      scroller.querySelectorAll('[data-tip]').forEach((x) => x.classList.toggle('on', x === b))
      const r = scroller.querySelector('[data-f=tip]'); if (r) { r.value = String(Math.min(35, t)); r.style.setProperty('--p', (Math.min(35, t) / 35) * 100 + '%') }
      return updateLive()
    }
    if (b.dataset.taxm) {
      const m = b.dataset.taxm
      if (m === bill.taxMode) return
      const sub = C.sub, amt = C.tax
      const tax = m === 'amt' ? Math.round(amt * 100) / 100 : sub > 0 ? Math.round((amt / sub) * 100000) / 1000 : 0
      setBill({ taxMode: m, tax })
      return
    }
    if (b.dataset.settle) return toggleSettle(b.dataset.settle, b)
    if (b.dataset.w) return stepWeight(b.dataset.id, b.dataset.w === '+' ? 1 : -1)
    if (b.dataset.person) return openPerson(b.dataset.person)
    if (b.dataset.item) return openItem(b.dataset.item)
    const a = b.dataset.act
    if (a === 'settings') openSettings()
    else if (a === 'clear-ex') clearExamples()
    else if (a === 'example') loadSample()
    else if (a === 'add-person') openPerson(null)
    else if (a === 'add-item') { if (!people.size) { toast('Add a person first'); return } openItem(null) }
    else if (a === 'round') setBill({ roundUp: !bill.roundUp })
    else if (a === 'share') { if (!C.total) { toast('Enter the bill amount first'); scroller.querySelector('[data-f=subtotal]')?.focus(); return } openShare() }
    else if (a === 'new') newBill()
  })
  scroller.addEventListener('input', (e) => {
    const f = e.target.dataset?.f
    if (f === 'subtotal') { bill = { ...bill, subtotal: Math.round(parseAmt(e.target.value) * 100) / 100 }; saveBill(); updateLive() }
    else if (f === 'tax') { bill = { ...bill, tax: Math.min(parseAmt(e.target.value), bill.taxMode === 'pct' ? 100 : 1e7) }; saveBill(); updateLive() }
    else if (f === 'tip') {
      const t = Number(e.target.value) || 0
      e.target.style.setProperty('--p', (t / 35) * 100 + '%')
      bill = { ...bill, tipPct: t }; saveBill()
      scroller.querySelectorAll('[data-tip]').forEach((x) => x.classList.toggle('on', Number(x.dataset.tip) === t))
      updateLive()
    }
  })
  scroller.addEventListener('focusout', (e) => {
    if (e.target.dataset?.f === 'subtotal' && bill.subtotal) e.target.value = amtIn(bill.subtotal)
  })
  scroller.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur() })

  // compact layout for small dashboard cards
  function sizeCheck() { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520) }
  try { const ro = new ResizeObserver(sizeCheck); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}
  sizeCheck()

  await load()
}
