// nexow:mobile-ready
// Meeting Cost — a live taxi-meter for meetings: who is in the room, what their time costs,
// and a rolling odometer that ticks up every second the meeting runs.
//
// STORAGE (ctx.store, one key per record so two devices never clobber each other)
//   grp:<id> -> { id, name, count, rate, unit ('hour'|'year'), color (0..5), order, sample? }
//   mtg:<id> -> { id, title, start, end (ms), ms (billed duration), cost, people, rate (per hour),
//                 currency, sample? }   finished meetings, newest 120 kept
//   live     -> { runStart (ms|null), accMs, accCost, startedAt (ms|null) }
//              the running meter: cost = accCost + ratePerMs * (now - runStart). Target
//              timestamps, never a decrementing counter, so time stays right across
//              pause / background / reload. Any rate change while running checkpoints first.
//   cfg      -> { currency, overhead (1 | 1.25 | 1.4), planned (minutes, 0 = open), title }
//   meta     -> { seeded: true }   examples are only ever added once
// Annual salaries convert to hourly over 2,080 work hours. No network: everything is calc.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('mc')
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
  // Signature: an ink "meter" slab with chartreuse digits; coral when you run over.
  const ROLE_COL = [
    { l: '#65a30d', d: '#c8f04a' }, { l: '#0284c7', d: '#38bdf8' }, { l: '#7c3aed', d: '#a78bfa' },
    { l: '#e11d48', d: '#fb7185' }, { l: '#d97706', d: '#fbbf24' }, { l: '#0d9488', d: '#2dd4bf' }
  ]
  let dark = false
  const rc = (i) => (dark ? ROLE_COL[i % 6].d : ROLE_COL[i % 6].l)
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#1b2410', 0.22) : mix(bg0, '#eef2df', 0.75)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.055) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', '#5b6b2a', 0.07),
      '--tx': tx,
      '--mu': mix(tx, bg, dark ? 0.46 : 0.42),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#33401a', 0.12),
      '--lime': '#c8f04a',
      '--ac': dark ? '#c8f04a' : '#4d7c0f',
      '--ac-soft': dark ? mix(bg, '#c8f04a', 0.16) : mix('#ffffff', '#84cc16', 0.16),
      '--hot': dark ? '#ff7a66' : '#e5412d',
      '--ac-ink': dark ? '#10130b' : '#ffffff',
      '--seg-on': dark ? mix(bg, '#ffffff', 0.17) : '#ffffff',
      '--save-bg': dark ? '#c8f04a' : '#15180f',
      '--save-tx': dark ? '#15180f' : '#c8f04a',
      '--av-ink': dark ? '#10130b' : '#ffffff',
      '--ink': dark ? '#10130b' : '#15180f',
      '--ink-tx': '#f2f6e4',
      '--ink-mu': 'rgba(242,246,228,.56)',
      '--ink-hair': 'rgba(242,246,228,.12)',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(30,40,10,.05), 0 10px 28px rgba(30,40,10,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.58)' : 'rgba(18,22,8,.32)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const nf1 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1 })
  const CURS = [
    { c: 'USD', f: 1 }, { c: 'EUR', f: 0.92 }, { c: 'GBP', f: 0.79 }, { c: 'CHF', f: 0.88 },
    { c: 'CAD', f: 1.37 }, { c: 'JPY', f: 150 }
  ]
  const fmtCache = new Map()
  const money = (v, cur, digits) => {
    const k = cur + '|' + digits
    let f = fmtCache.get(k)
    if (!f) {
      try { f = new Intl.NumberFormat(LOC, { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol', ...(digits != null ? { minimumFractionDigits: digits, maximumFractionDigits: digits } : {}) }) } catch { f = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD' }) }
      fmtCache.set(k, f)
    }
    return f.format(v)
  }
  const curLabel = (c) => { const sym = money(0, c, 0).replace(/[\d.,\s]/g, ''); return sym && sym !== c ? `${c} ${esc(sym)}` : c }
  const curFrac = (cur) => (cur === 'JPY' ? 0 : 2)
  const m$ = (v) => money(v, cfg.currency, v >= 1000 || cfg.currency === 'JPY' ? 0 : curFrac(cfg.currency))
  const r$ = (v) => money(v, cfg.currency, Math.abs(v - Math.round(v)) < 0.005 || v >= 1000 || cfg.currency === 'JPY' ? 0 : 2)
  const k$ = (v) => (v >= 10000 ? money(v / 1000, cfg.currency, v % 1000 ? 1 : 0).replace(/\.0(?=\D*$)/, '') + 'k' : r$(v))
  const mExact = (v) => money(v, cfg.currency, curFrac(cfg.currency))
  const fxF = () => (CURS.find((x) => x.c === cfg.currency) || CURS[0]).f
  const pad = (n) => String(n).padStart(2, '0')
  const clock = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
    return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`
  }
  const dur = (ms) => { if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} s`; const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + ' min' : ''}` }
  const fmtDay = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtNarrow = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const initials = (s) => (String(s).trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2) || '?').toUpperCase()
  const num = (s) => { const n = parseFloat(String(s).replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? n : 0 }
  const startOfDay = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="3"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2.5" fill="currentColor" stroke="none"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    gear: '<path d="M12 9a3 3 0 1 1 0 6 3 3 0 1 1 0-6z"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.5-2-3.4-2.3 1a7.5 7.5 0 0 0-2.6-1.5L14 2.6h-4l-.5 2.5A7.5 7.5 0 0 0 6.9 6.6l-2.3-1-2 3.4 2 1.5a7.6 7.6 0 0 0 0 3l-2 1.5 2 3.4 2.3-1a7.5 7.5 0 0 0 2.6 1.5l.5 2.5h4l.5-2.5a7.5 7.5 0 0 0 2.6-1.5l2.3 1 2-3.4z"/>',
    reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    cup: '<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M9 3.5c0 1.5 1.5 1.5 1.5 3M12.5 3.5c0 1.5 1.5 1.5 1.5 3"/>',
    slice: '<path d="M4 6.5c5-3 11-3 16 0L12 21z"/><path d="M9 10.5h.01M14 9h.01M12 14h.01" stroke-width="3"/>',
    person: '<path d="M12 4a3.5 3.5 0 1 1 0 7 3.5 3.5 0 1 1 0-7z"/><path d="M5 20c1-3.6 3.6-5.5 7-5.5s6 1.9 7 5.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>'
  }
  const MILES = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 1e6]
  const HOURS_YEAR = 2080

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'mc-app'
  app.innerHTML = `
<style>
#root.mc{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.mc>#mc-app{overflow:hidden!important;min-height:0}
#mc-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#mc-app *{box-sizing:border-box}
#root #mc-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .12s}
#root #mc-app button:active{transform:scale(.96)}
#root #mc-app svg{max-height:none!important}
#mc-app .ic{width:20px;height:20px;flex:none}
#mc-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
/* header */
#mc-app .hd{display:flex;align-items:flex-end;gap:12px;padding:2px 2px 12px}
#mc-app .hd .t{flex:1;min-width:0}
#mc-app .eyebrow{font-size:12.5px;font-weight:750;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);white-space:nowrap}
#root #mc-app .ttl{display:block;margin-top:2px;font-size:30px;line-height:1.08;font-weight:800;letter-spacing:-.025em;max-width:100%;overflow:hidden;text-overflow:ellipsis;text-align:left}
#root #mc-app .gear{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--mu);flex:none}
/* meter slab */
#mc-app .meter{position:relative;border-radius:28px;padding:16px 18px 18px;color:var(--ink-tx);background:
  radial-gradient(120% 90% at 100% 0%,rgba(200,240,74,.16),transparent 55%),
  repeating-linear-gradient(0deg,rgba(255,255,255,.025) 0 1px,transparent 1px 4px),var(--ink);
  box-shadow:0 18px 40px -18px rgba(20,30,0,.55),inset 0 0 0 1px rgba(200,240,74,.10);overflow:hidden}
#mc-app .meter.over{background:radial-gradient(120% 90% at 100% 0%,rgba(255,110,90,.22),transparent 55%),repeating-linear-gradient(0deg,rgba(255,255,255,.025) 0 1px,transparent 1px 4px),var(--ink)}
#mc-app .mtop{display:flex;align-items:center;justify-content:space-between;gap:10px}
#mc-app .pill{display:inline-flex;align-items:center;gap:7px;height:26px;padding:0 11px;border-radius:13px;background:rgba(242,246,228,.08);font-size:11.5px;font-weight:800;letter-spacing:.1em;white-space:nowrap}
#mc-app .pill i{width:8px;height:8px;border-radius:50%;background:var(--ink-mu)}
#mc-app .pill.live{color:var(--lime)}
#mc-app .pill.live i{background:var(--lime);box-shadow:0 0 0 0 rgba(200,240,74,.6);animation:mc-pulse 1.6s infinite}
#mc-app .pill.over{color:#ff8a76}
#mc-app .pill.over i{background:#ff8a76;animation:mc-pulse-hot 1.1s infinite}
@keyframes mc-pulse-hot{0%{box-shadow:0 0 0 0 rgba(255,138,118,.6)}70%{box-shadow:0 0 0 8px rgba(255,138,118,0)}100%{box-shadow:0 0 0 0 rgba(255,138,118,0)}}
@keyframes mc-pulse{0%{box-shadow:0 0 0 0 rgba(200,240,74,.55)}70%{box-shadow:0 0 0 8px rgba(200,240,74,0)}100%{box-shadow:0 0 0 0 rgba(200,240,74,0)}}
#mc-app .el{font-size:17px;font-weight:700;color:var(--ink-tx);letter-spacing:.02em;white-space:nowrap}
#mc-app .el small{color:var(--ink-mu);font-weight:600;font-size:12px;margin-right:6px;letter-spacing:.06em;text-transform:uppercase}
#mc-app .odo{display:flex;align-items:flex-start;justify-content:center;margin:14px 0 2px;font-weight:800;letter-spacing:-.02em;line-height:1;color:var(--lime);filter:drop-shadow(0 0 16px rgba(200,240,74,.28));white-space:nowrap;font-size:64px;height:1.04em;overflow:hidden}
#mc-app .meter.over .odo{color:#ffb4a6;filter:drop-shadow(0 0 16px rgba(255,120,100,.3))}
#mc-app .odo .cur{font-size:.46em;margin:.12em .08em 0 0;opacity:.85;font-weight:750}
#mc-app .odo .digs{display:flex}
#mc-app .dg{display:inline-block;width:.64em;height:1.04em;overflow:hidden;position:relative}
#mc-app .dg .rl{display:block;transition:transform .3s cubic-bezier(.2,.9,.25,1);will-change:transform}
#mc-app .dg .rl span{display:block;height:1.04em;line-height:1.04em;text-align:center}
#mc-app .sp{display:inline-block;width:.28em;text-align:center;opacity:.75}
#mc-app .rate{text-align:center;font-size:14.5px;font-weight:650;color:var(--ink-mu);white-space:nowrap}
#mc-app .rate b{color:var(--ink-tx);font-weight:750}
#mc-app .ticks{display:grid;grid-template-columns:repeat(60,1fr);gap:2px;align-items:end;height:18px;margin:14px 2px 0}
#mc-app .ticks i{display:block;height:9px;border-radius:2px;background:rgba(242,246,228,.13);transition:background .25s,height .25s}
#mc-app .ticks i:nth-child(5n){height:15px}
#mc-app .ticks i.on{background:var(--lime)}
#mc-app .meter.over .ticks i.on{background:#ff8a76}
#mc-app .plan{margin-top:14px}
#mc-app .track{position:relative;height:8px;border-radius:4px;background:rgba(242,246,228,.1);overflow:hidden}
#mc-app .track .f{position:absolute;left:0;top:0;bottom:0;border-radius:4px;background:var(--lime);transition:width .6s cubic-bezier(.2,.8,.2,1)}
#mc-app .track .o{position:absolute;top:0;bottom:0;background:repeating-linear-gradient(-45deg,#ff7a66 0 5px,#e5412d 5px 10px);transition:all .6s cubic-bezier(.2,.8,.2,1)}
#mc-app .track .mk{position:absolute;top:-2px;bottom:-2px;width:2px;background:var(--ink-tx);opacity:.7}
#mc-app .pl{display:flex;justify-content:space-between;gap:10px;margin-top:8px;font-size:13px;font-weight:600;color:var(--ink-mu);white-space:nowrap}
#mc-app .pl b{color:var(--ink-tx);font-weight:750}
#mc-app .pl .hot{color:#ff8a76}
#mc-app .acts{display:flex;gap:10px;margin-top:16px}
#root #mc-app .go{flex:1;height:54px;border-radius:27px;background:var(--lime);color:#15180f;font-size:17px;font-weight:800;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 8px 22px -10px rgba(200,240,74,.8)}
#root #mc-app .go .ic{width:22px;height:22px}
#root #mc-app .sec{height:54px;padding:0 20px;border-radius:27px;background:rgba(242,246,228,.09);color:var(--ink-tx);font-size:16px;font-weight:750;display:flex;align-items:center;gap:8px;box-shadow:inset 0 0 0 1px var(--ink-hair)}
#root #mc-app .sec.icon{width:54px;padding:0;justify-content:center}
#mc-app .hint{margin-top:12px;text-align:center;font-size:13px;color:var(--ink-mu)}
/* planned length */
#mc-app .seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;padding:4px;border-radius:16px;background:var(--sf2)}
#root #mc-app .seg button{height:38px;border-radius:12px;font-size:14px;font-weight:700;color:var(--mu);display:flex;align-items:center;justify-content:center;gap:6px}
#root #mc-app .seg button.on{background:var(--seg-on);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#mc-app .row-l{display:flex;align-items:center;justify-content:space-between;margin:20px 4px 8px;gap:10px}
#mc-app .row-l h2{margin:0;font-size:13px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#mc-app .row-l span{font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* equivalents */
#mc-app .eq{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}
#mc-app .eqc{background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:20px;padding:12px 12px 11px;min-width:0}
#mc-app .eqc .ic{width:18px;height:18px;color:var(--ac)}
#mc-app .eqc b{display:block;margin-top:6px;font-size:19px;font-weight:800;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#mc-app .eqc small{display:block;font-size:12px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* attendees */
#mc-app .card{background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:22px;overflow:hidden}
#mc-app .ex{display:flex;align-items:center;gap:10px;padding:10px 12px 10px 16px;background:var(--ac-soft);font-size:13.5px;font-weight:650;color:var(--tx)}
#mc-app .ex span{flex:1;min-width:0}
#root #mc-app .ex button{height:34px;padding:0 14px;border-radius:17px;background:var(--sf);color:var(--tx);font-size:13.5px;font-weight:750}
#mc-app .grp{display:flex;align-items:center;gap:12px;padding:10px 10px 10px 14px;min-height:64px}
#mc-app .grp.in{opacity:0;animation:mc-in .4s cubic-bezier(.2,.8,.2,1) forwards;animation-delay:calc(var(--i,0) * 45ms)}
#mc-app .grp+.grp{border-top:1px solid var(--hair)}
@keyframes mc-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
#mc-app .av{width:40px;height:40px;border-radius:14px;display:grid;place-items:center;font-size:14px;font-weight:800;color:var(--av-ink);flex:none;background:var(--rc);position:relative}
#mc-app .av em{position:absolute;right:-5px;bottom:-5px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;background:var(--tx);color:var(--sf);font-style:normal;font-size:11.5px;font-weight:800;display:grid;place-items:center;border:2px solid var(--sf)}
#root #mc-app .gi{flex:1;min-width:0;text-align:left;display:block}
#mc-app .gi b{display:block;font-size:16px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#mc-app .gi small{display:block;font-size:13px;color:var(--mu);font-weight:550;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#mc-app .stp{display:flex;align-items:center;gap:2px;background:var(--sf2);border-radius:22px;padding:2px;flex:none}
#root #mc-app .stp button{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;color:var(--tx)}
#mc-app .stp button .ic{width:18px;height:18px}
#mc-app .stp output{min-width:22px;text-align:center;font-weight:800;font-size:16px}
#root #mc-app .addr{display:flex;align-items:center;gap:10px;width:100%;padding:0 16px;height:54px;border-top:1px solid var(--hair);color:var(--ac);font-weight:750;font-size:15.5px}
#root #mc-app .tpls{max-width:none!important;width:calc(100% + 32px);display:flex;gap:8px;overflow-x:auto;margin:12px -16px 0;padding:0 16px 2px;scrollbar-width:none}
#mc-app .tpls::-webkit-scrollbar{display:none}
#root #mc-app .tpl{flex:none;height:40px;padding:0 15px;border-radius:20px;background:var(--sf);border:1px solid var(--hair);font-size:14px;font-weight:700;color:var(--tx);max-width:none!important}
#root #mc-app .tpl small{color:var(--mu);font-weight:600;margin-left:5px}
#mc-app .empty{padding:22px 18px;text-align:center}
#mc-app .empty b{display:block;font-size:17px;font-weight:800}
#mc-app .empty p{margin:6px 0 0;color:var(--mu);font-size:14px}
/* history */
#mc-app .wk{display:flex;align-items:flex-end;gap:12px;padding:16px 16px 14px}
#mc-app .wk .tot{flex:1;min-width:0}
#mc-app .wk .tot b{display:block;font-size:26px;font-weight:800;letter-spacing:-.025em;white-space:nowrap}
#mc-app .wk .tot small.k{font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);margin-bottom:2px}
#mc-app .wk .tot small{display:block;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#mc-app .bars{display:grid;grid-template-columns:repeat(7,12px);gap:5px;align-items:end;height:58px;flex:none}
#mc-app .bars div{display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end}
#mc-app .bars i{display:block;width:12px;border-radius:5px;background:var(--ac-soft);min-height:4px;transition:height .6s cubic-bezier(.2,.8,.2,1)}
#mc-app .bars i.has{background:var(--ac)}
#mc-app .bars em{font-style:normal;font-size:10.5px;font-weight:700;color:var(--mu);line-height:1}
#root #mc-app .hm{display:flex;align-items:center;gap:12px;width:100%;padding:11px 16px;min-height:62px;border-top:1px solid var(--hair);text-align:left}
#mc-app .hm .hi{flex:1;min-width:0}
#mc-app .hm b{display:block;font-size:15.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#mc-app .hm small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#mc-app .hm .c{font-size:16px;font-weight:800;white-space:nowrap}
#mc-app .tag{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:6px;background:var(--sf2);color:var(--mu);font-size:10.5px;font-weight:750;letter-spacing:.04em;text-transform:uppercase;vertical-align:2px}
#root #mc-app .more{width:100%;height:46px;border-top:1px solid var(--hair);color:var(--ac);font-weight:750;font-size:14.5px}
#mc-app .foot{margin:18px 8px 0;text-align:center;font-size:12px;color:var(--mu);line-height:1.45}
/* skeleton + error */
#mc-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:mc-sh 1.2s linear infinite;border-radius:14px}
@keyframes mc-sh{from{background-position:200% 0}to{background-position:-200% 0}}
#mc-app .err{margin-top:40px;padding:26px 20px;text-align:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:24px}
#mc-app .err b{display:block;font-size:18px;font-weight:800}
#mc-app .err p{color:var(--mu);margin:6px 0 16px}
#root #mc-app .err button{height:48px;padding:0 26px;border-radius:24px;background:var(--ac);color:var(--ac-ink);font-weight:800}
/* sheet */
#mc-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #mc-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#mc-app .layer.show{display:block}
#mc-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#mc-app .layer.open .scrim{opacity:1}
#root #mc-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:28px 28px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#root #mc-app .layer.open .panel{transform:translateY(0)}
#root #mc-app .panel.drag{transition:none}
#mc-app .grab{height:26px;display:grid;place-items:center;touch-action:none;flex:none}
#mc-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#mc-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain}
#mc-app .shd{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;gap:10px}
#mc-app .shd b{font-size:20px;font-weight:800}
#root #mc-app .shd button{width:36px;height:36px;border-radius:18px;background:var(--sf2);display:grid;place-items:center;color:var(--mu)}
#mc-app .lbl{margin:16px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#mc-app input.in{width:100%;height:50px;border:1.5px solid var(--hair);border-radius:16px;padding:0 14px;background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:650;outline:0;user-select:text;-webkit-user-select:text}
#mc-app input.in:focus{border-color:var(--ac)}
#mc-app .rrow{display:flex;gap:10px;align-items:center}
#mc-app .rrow .in{flex:1;min-width:0}
#mc-app .bigstp{display:flex;align-items:center;justify-content:space-between;background:var(--sf2);border-radius:18px;padding:5px}
#root #mc-app .bigstp button{width:48px;height:48px;border-radius:14px;background:var(--sf);display:grid;place-items:center;box-shadow:0 1px 3px rgba(0,0,0,.08)}
#mc-app .bigstp output{font-size:24px;font-weight:800}
#mc-app .chips{display:flex;flex-wrap:wrap;gap:6px}
#root #mc-app .chip{height:36px;padding:0 12px;border-radius:18px;background:var(--sf2);font-size:13.5px;font-weight:700;color:var(--tx)}
#root #mc-app .chip.on{background:var(--ac);color:var(--ac-ink)}
#mc-app .sinfo{margin-top:10px;font-size:13px;color:var(--mu);line-height:1.4}
#mc-app .sinfo b{color:var(--tx)}
#mc-app .sact{display:flex;gap:10px;margin-top:22px}
#root #mc-app .sact .del{height:52px;padding:0 18px;border-radius:26px;color:var(--hot);background:color-mix(in srgb,var(--hot) 11%,transparent);font-weight:750;display:flex;align-items:center;gap:6px}
#root #mc-app .sact .save{flex:1;height:52px;border-radius:26px;background:var(--save-bg);color:var(--save-tx);font-weight:800;font-size:16px}
/* summary sheet */
#mc-app .sum{border-radius:22px;padding:18px;background:var(--ink);color:var(--ink-tx);text-align:center;margin-top:6px}
#mc-app .sum small{display:block;font-size:12px;font-weight:750;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-mu)}
#mc-app .sum b{display:block;margin-top:6px;font-size:46px;font-weight:800;letter-spacing:-.03em;color:var(--lime);line-height:1.05;white-space:nowrap}
#mc-app .sum .sg{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:14px}
#mc-app .sum .sg div{background:rgba(242,246,228,.07);border-radius:14px;padding:9px 4px}
#mc-app .sum .sg strong{display:block;font-size:16px;font-weight:800;white-space:nowrap}
#mc-app .sum .sg span{display:block;font-size:11.5px;color:var(--ink-mu);font-weight:600}
/* toast + fx */
#mc-app .toast{position:absolute;left:50%;bottom:28px;z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:48px;border-radius:24px;background:#15180f;color:#f2f6e4;font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#mc-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#mc-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:8px}
#root #mc-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.12);color:#c8f04a;font-weight:800}
#root #mc-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#mc-app.compact .scroll{padding:8px;display:flex;flex-direction:column}
#mc-app.compact .hd,#mc-app.compact .after,#mc-app.compact .plan,#mc-app.compact .hint{display:none}
#mc-app.compact .meter{flex:1;display:flex;flex-direction:column;justify-content:space-between;padding:14px 16px 14px;border-radius:24px}
#mc-app.compact .odo{margin-top:8px}
#mc-app.compact .ticks{margin-top:8px}
#mc-app.compact .acts{margin-top:12px}
#root #mc-app.compact .go,#root #mc-app.compact .sec{height:48px}
#root #mc-app.compact .sec.icon{width:48px}
@media (prefers-reduced-motion:reduce){#mc-app *{animation:none!important;transition:none!important}#mc-app .grp{opacity:1}}
</style>
<div class="scroll"></div>
<canvas class="fx"></canvas>
<div class="layer" role="dialog" aria-modal="true" aria-label="Edit"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); renderAll(false) }) || (() => {}))

  const scroller = app.querySelector('.scroll')
  const fx = app.querySelector('canvas.fx')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  // compact layout for small dashboard cards
  const sizeCheck = () => {
    const was = app.classList.contains('compact')
    app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520)
    if (loaded) { fitOdo(); if (was !== app.classList.contains('compact')) tick(true) }
  }

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:110px;height:12px;border-radius:6px"></div><div class="sk" style="width:190px;height:30px;border-radius:10px;margin-top:8px"></div></div></div>
<div class="sk" style="height:300px;border-radius:28px"></div>
<div class="eq">${'<div class="sk" style="height:82px;border-radius:20px"></div>'.repeat(3)}</div>
<div class="sk" style="height:220px;margin-top:20px;border-radius:22px"></div>`

  // ───────────────────────── state ─────────────────────────
  const groups = new Map()
  const meetings = new Map()
  let cfg = { currency: 'USD', overhead: 1, planned: 30, title: 'Weekly sync' }
  let live = { runStart: null, accMs: 0, accCost: 0, startedAt: null }
  let loaded = false
  let histAll = false

  const hourly = (g) => (g.unit === 'year' ? (Number(g.rate) || 0) / HOURS_YEAR : Number(g.rate) || 0)
  const ratePerHour = () => { let s = 0; for (const g of groups.values()) s += hourly(g) * (Number(g.count) || 0); return s * (cfg.overhead || 1) }
  const people = () => { let s = 0; for (const g of groups.values()) s += Number(g.count) || 0; return s }
  const running = () => live.runStart != null
  const elapsed = (now = Date.now()) => live.accMs + (running() ? Math.max(0, now - live.runStart) : 0)
  const costAt = (now = Date.now()) => live.accCost + (running() ? (ratePerHour() / 36e5) * Math.max(0, now - live.runStart) : 0)
  const groupLine = (g) => {
    const each = g.unit === 'year' ? `${k$(Number(g.rate) || 0)}/yr · ${money(hourly(g), cfg.currency, 0)}/h` : `${r$(Number(g.rate) || 0)}/h`
    return g.count > 1 ? `${g.count} × ${each}` : each
  }
  const sortedGroups = () => [...groups.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.id).localeCompare(b.id))

  // ───────────────────────── persistence ─────────────────────────
  const put = (k, v) => ctx.store.put(k, v).catch(() => { toast('Couldn’t save — check your connection') })
  const del = (k) => ctx.store.delete(k).catch(() => { toast('Couldn’t delete — check your connection') })
  const saveLive = () => put('live', live)
  const saveCfg = () => put('cfg', cfg)
  // close the current segment at the old rate before anything that changes the rate
  function checkpoint() {
    if (!running()) return
    const now = Date.now()
    live = { ...live, accCost: costAt(now), accMs: elapsed(now), runStart: now }
    saveLive(); schedule()
  }

  function SAMPLES() {
    const now = Date.now()
    const g = [
      { name: 'Engineers', count: 4, rate: 95, unit: 'hour' },
      { name: 'Product manager', count: 1, rate: 120, unit: 'hour' },
      { name: 'Designer', count: 1, rate: 90, unit: 'hour' },
      { name: 'Eng manager', count: 1, rate: 185000, unit: 'year' }
    ].map((o, i) => ({ id: 'ex' + i + '-' + uid(), ...o, color: i, order: i, sample: true }))
    const day = (d, h, m) => { const x = new Date(now); x.setDate(x.getDate() - d); x.setHours(h, m, 0, 0); return x.getTime() }
    const h = [
      { title: 'Daily standup', d: 0, h: 9, m: 30, min: 18, people: 6, rate: 610 },
      { title: 'Sprint planning', d: 1, h: 14, m: 0, min: 74, people: 9, rate: 905 },
      { title: 'Daily standup', d: 1, h: 9, m: 30, min: 22, people: 6, rate: 610 },
      { title: 'Design review', d: 2, h: 11, m: 0, min: 47, people: 5, rate: 520 },
      { title: 'All-hands', d: 4, h: 16, m: 0, min: 52, people: 45, rate: 3900 },
      { title: '1:1 with Maya', d: 5, h: 10, m: 0, min: 31, people: 2, rate: 230 }
    ].map((o, i) => {
      const start = day(o.d, o.h, o.m), ms = o.min * 60000
      return { id: 'exm' + i + '-' + uid(), title: o.title, start, end: start + ms, ms, cost: Math.round(o.rate * o.min / 60 * 100) / 100, people: o.people, rate: o.rate, currency: 'USD', sample: true }
    }).filter((m) => m.end < now)
    return { g, h }
  }

  async function load() {
    loaded = false
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    groups.clear(); meetings.clear()
    let seeded = false
    for (const r of rows || []) {
      const k = String(r.key), v = r.value
      if (!v || typeof v !== 'object') continue
      if (k === 'meta') { seeded = !!v.seeded; continue }
      if (k === 'cfg') { cfg = { ...cfg, ...v }; continue }
      if (k === 'live') { live = { runStart: Number.isFinite(v.runStart) ? v.runStart : null, accMs: Number(v.accMs) || 0, accCost: Number(v.accCost) || 0, startedAt: v.startedAt ?? null }; continue }
      if (k.startsWith('grp:')) { if (typeof v.name === 'string') groups.set(v.id || k.slice(4), { ...v, id: v.id || k.slice(4) }); continue }
      if (k.startsWith('mtg:')) { if (Number.isFinite(v.cost)) meetings.set(v.id || k.slice(4), { ...v, id: v.id || k.slice(4) }) }
    }
    if (!CURS.some((x) => x.c === cfg.currency)) cfg.currency = 'USD'
    if (!seeded) {
      if (groups.size === 0 && meetings.size === 0) {
        const { g, h } = SAMPLES()
        for (const x of g) groups.set(x.id, x)
        for (const x of h) meetings.set(x.id, x)
        Promise.all([ctx.store.put('meta', { seeded: true }), ctx.store.put('cfg', cfg), ...g.map((x) => ctx.store.put('grp:' + x.id, x)), ...h.map((x) => ctx.store.put('mtg:' + x.id, x))]).catch(() => {})
      } else ctx.store.put('meta', { seeded: true }).catch(() => {})
    }
    // keep the history bounded
    const old = [...meetings.values()].sort((a, b) => b.end - a.end).slice(120)
    for (const m of old) { meetings.delete(m.id); ctx.store.delete('mtg:' + m.id).catch(() => {}) }
    loaded = true
    mile = MILES.filter((x) => x <= costAt() / fxF()).pop() || 0
    renderAll(true)
    kick()
  }

  function showError(e) {
    scroller.innerHTML = `<div class="err"><b>Couldn’t open your meetings</b><p>${esc(e?.message || 'Something went wrong.')}</p><button data-act="retry">Retry</button></div>`
  }

  // ───────────────────────── render ─────────────────────────
  let odoPattern = '', odoCols = []
  function renderAll(initial) {
    if (!loaded) return
    const st = scroller.scrollTop
    const gs = sortedGroups()
    const hasEx = gs.some((g) => g.sample) || [...meetings.values()].some((m) => m.sample)
    const n = people(), rph = ratePerHour()
    const plans = [15, 30, 45, 60, 90, 0]
    scroller.innerHTML = `
<div class="hd"><div class="t"><div class="eyebrow">Meeting cost</div><button class="ttl" data-act="settings">${esc(cfg.title || 'Untitled meeting')}</button></div>
<button class="gear" data-act="settings" aria-label="Settings">${ic(I.gear)}</button></div>
<div class="meter">
  <div class="mtop"><span class="pill"><i></i><span class="pt">READY</span></span><span class="el"><small>Elapsed</small><span class="et">0:00</span></span></div>
  <div class="odo" aria-live="off"><span class="cur"></span><span class="digs"></span></div>
  <div class="rate"></div>
  <div class="ticks">${'<i></i>'.repeat(60)}</div>
  <div class="plan"><div class="track"><div class="f"></div><div class="o"></div><div class="mk"></div></div><div class="pl"><span class="pl1"></span><span class="pl2"></span></div></div>
  <div class="acts"></div>
  <div class="hint"></div>
</div>
<div class="after">
<div class="eq">
  <div class="eqc">${ic(I.person)}<b class="eq1">—</b><small>per person</small></div>
  <div class="eqc">${ic(I.cup)}<b class="eq2">—</b><small>coffees</small></div>
  <div class="eqc">${ic(I.slice)}<b class="eq3">—</b><small>pizzas</small></div>
</div>
<div class="row-l"><h2>Planned length</h2><span class="planlab"></span></div>
<div class="seg plan-seg">${plans.map((p) => `<button data-plan="${p}" class="${(cfg.planned || 0) === p ? 'on' : ''}">${p ? (p < 60 ? p + 'm' : p / 60 + 'h').replace('1.5h', '1½h') : 'Open'}</button>`).join('')}</div>
<div class="row-l"><h2>In the room</h2><span>${n ? `${plural(n, 'person', 'people')} · ${m$(rph)}/h` : 'Nobody yet'}</span></div>
<div class="card">
  ${hasEx ? `<div class="ex"><span>Example team — make it yours</span><button data-act="clear-ex">Clear</button></div>` : ''}
  ${gs.length ? gs.map((g, i) => `<div class="grp${initial ? ' in' : ''}" style="--i:${i};--rc:${rc(g.color ?? i)}" data-id="${esc(g.id)}">
    <div class="av">${esc(initials(g.name))}${g.count > 1 ? `<em>${g.count}</em>` : ''}</div>
    <button class="gi" data-edit="${esc(g.id)}"><b>${esc(g.name)}</b><small>${groupLine(g)}</small></button>
    <div class="stp"><button data-dec="${esc(g.id)}" aria-label="One less">${ic(I.minus)}</button><output>${g.count}</output><button data-inc="${esc(g.id)}" aria-label="One more">${ic(I.plus)}</button></div>
  </div>`).join('') : `<div class="empty"><b>Who’s in the meeting?</b><p>Add roles with their hourly rate or salary, or start from a team below.</p></div>`}
  <button class="addr" data-act="add">${ic(I.plus)}Add a role</button>
</div>
<div class="tpls">${TEAMS.map((t, i) => `<button class="tpl" data-team="${i}">${esc(t.name)}<small>${t.planned}m</small></button>`).join('')}</div>
${historyHtml()}
<div class="foot">Salaries convert over ${nf.format(HOURS_YEAR)} work hours a year${cfg.overhead > 1 ? ` · rates include +${Math.round((cfg.overhead - 1) * 100)}% overhead` : ''}.<br>Coffees ≈ ${m$(5 * fxF())}, pizzas ≈ ${m$(20 * fxF())}. Everything stays on your account.</div>
</div>`
    if (!initial) scroller.scrollTop = st
    odoPattern = ''
    fitOdo()
    tick(true)
  }

  function historyHtml() {
    const all = [...meetings.values()].sort((a, b) => b.end - a.end)
    if (!all.length) return `<div class="row-l"><h2>Past meetings</h2></div><div class="card"><div class="empty"><b>No meetings logged yet</b><p>End a meeting and save it to see your week add up.</p></div></div>`
    const now = Date.now(), d0 = startOfDay(now)
    const days = [...Array(7)].map((_, i) => d0 - (6 - i) * 864e5)
    const per = days.map((d) => all.filter((m) => m.end >= d && m.end < d + 864e5 && m.currency === cfg.currency).reduce((s, m) => s + m.cost, 0))
    const wk = all.filter((m) => m.end >= days[0] && m.currency === cfg.currency)
    const tot = wk.reduce((s, m) => s + m.cost, 0), hrs = wk.reduce((s, m) => s + m.ms, 0)
    const mx = Math.max(1, ...per)
    const list = histAll ? all.slice(0, 60) : all.slice(0, 4)
    return `<div class="row-l"><h2>Past meetings</h2><span>${plural(all.length, 'meeting', 'meetings')}</span></div>
<div class="card">
  <div class="wk"><div class="tot"><small class="k">Last 7 days</small><b>${m$(tot)}</b><small>${plural(wk.length, 'meeting', 'meetings')} · ${dur(hrs)}</small></div>
  <div class="bars">${days.map((d, i) => `<div><i class="${per[i] ? 'has' : ''}" style="height:${Math.max(4, Math.round(per[i] / mx * 42))}px"></i><em>${fmtNarrow.format(d)}</em></div>`).join('')}</div></div>
  ${list.map((m) => `<button class="hm" data-mtg="${esc(m.id)}"><div class="hi"><b>${esc(m.title || 'Meeting')}${m.sample ? '<span class="tag">Example</span>' : ''}</b><small>${fmtDay.format(m.start)} · ${dur(m.ms)} · ${plural(m.people || 0, 'person', 'people')}</small></div><span class="c">${money(m.cost, m.currency || 'USD', m.cost >= 1000 ? 0 : curFrac(m.currency || 'USD'))}</span></button>`).join('')}
  ${all.length > 4 ? `<button class="more" data-act="more">${histAll ? 'Show less' : `Show all ${all.length}`}</button>` : ''}
</div>`
  }

  // odometer: rolling digit columns, rebuilt only when the shape of the number changes
  function fitOdo() {
    const odo = scroller.querySelector('.odo')
    if (!odo) return
    const meter = odo.parentElement
    const w = meter.clientWidth - 36
    const str = mExact(Math.max(costAt(), cfg.currency === 'JPY' ? 99999 : 9999.99))
    const parts = splitMoney(str)
    let units = parts.cur.length * 0.3 + 0.1
    for (const ch of parts.body) units += /\d/.test(ch) ? 0.64 : 0.28
    const max = app.classList.contains('compact') ? 60 : 68
    odo.style.fontSize = Math.max(34, Math.min(max, Math.floor(w / units))) + 'px'
  }
  function splitMoney(str) {
    let cur = '', body = ''
    const m = /^([^\d]*?)\s*([\d.,\s]+)\s*([^\d]*)$/.exec(str)
    if (m) { cur = (m[1] || m[3] || '').trim(); body = m[2].trim() } else body = str
    return { cur, body }
  }
  function setOdo(value) {
    const odo = scroller.querySelector('.odo')
    if (!odo) return
    const { cur, body } = splitMoney(mExact(value))
    const pattern = cur + '|' + body.replace(/\d/g, '0')
    const digs = odo.querySelector('.digs')
    if (pattern !== odoPattern) {
      const refit = odoPattern !== ''
      odoPattern = pattern
      odo.querySelector('.cur').textContent = cur
      digs.innerHTML = [...body].map((ch) => /\d/.test(ch) ? `<span class="dg"><span class="rl">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `<span>${d}</span>`).join('')}</span></span>` : `<span class="sp">${esc(ch)}</span>`).join('')
      odoCols = [...digs.querySelectorAll('.rl')]
      odoCols.forEach((c) => { c.style.transition = 'none' })
      void digs.offsetWidth
      setDigits(body)
      void digs.offsetWidth
      odoCols.forEach((c) => { c.style.transition = '' })
      if (refit) fitOdo()
      return
    }
    setDigits(body)
  }
  function setDigits(body) {
    let j = 0
    for (const ch of body) {
      if (!/\d/.test(ch)) continue
      const c = odoCols[j++]
      if (!c) continue
      const t = `translateY(${-Number(ch) * 1.04}em)`
      if (c.style.transform !== t) c.style.transform = t
    }
  }

  // one sync update of everything that moves; cheap enough for ~10 Hz
  let lastTick = 0, mile = 0
  function tick(force) {
    if (!loaded) return
    const now = Date.now()
    if (!force && now - lastTick < 100) return
    lastTick = now
    const meter = scroller.querySelector('.meter')
    if (!meter) return
    const el = elapsed(now), cost = costAt(now), rph = ratePerHour(), n = people()
    const plannedMs = (cfg.planned || 0) * 60000
    const over = plannedMs > 0 && el > plannedMs
    const run = running(), started = el > 0
    meter.classList.toggle('over', over)
    const pill = meter.querySelector('.pill')
    pill.className = 'pill' + (run ? (over ? ' over' : ' live') : '')
    pill.querySelector('.pt').textContent = run ? (over ? 'OVERTIME' : 'LIVE') : started ? 'PAUSED' : 'READY'
    meter.querySelector('.et').textContent = clock(el)
    setOdo(run ? costAt(live.runStart + Math.floor((now - live.runStart) / 1000) * 1000) : cost)
    meter.querySelector('.rate').innerHTML = n ? `<b>${mExact(rph / 60)}</b> a minute · <b>${money(rph / 3600, cfg.currency, cfg.currency === 'JPY' ? 0 : 2)}</b> a second` : 'Add who’s in the room to start the meter'
    const sec = started ? Math.floor(el / 1000) % 60 : 0
    const lit = started && sec === 0 && el >= 1000 ? 60 : sec
    meter.querySelectorAll('.ticks i').forEach((t, i) => t.classList.toggle('on', i < lit))
    // plan track
    const plan = meter.querySelector('.plan')
    if (plannedMs > 0 && n) {
      plan.style.display = ''
      const span = Math.max(plannedMs, el)
      meter.querySelector('.f').style.width = (Math.min(el, plannedMs) / span * 100) + '%'
      const o = meter.querySelector('.o')
      o.style.left = (plannedMs / span * 100) + '%'; o.style.width = (Math.max(0, el - plannedMs) / span * 100) + '%'
      meter.querySelector('.mk').style.left = `calc(${plannedMs / span * 100}% - 1px)`
      meter.querySelector('.mk').style.display = over ? '' : 'none'
      if (over) {
        const extra = (rph / 36e5) * (el - plannedMs)
        meter.querySelector('.pl1').innerHTML = `<span class="hot">Over by <b class="hot">${clock(el - plannedMs)}</b></span>`
        meter.querySelector('.pl2').innerHTML = `<span class="hot">+${m$(Math.max(0, extra))} so far</span>`
      } else {
        meter.querySelector('.pl1').innerHTML = `${clock(Math.max(0, plannedMs - el))} left`
        meter.querySelector('.pl2').innerHTML = `<b>${m$(cost + (rph / 36e5) * (plannedMs - el))}</b> at ${cfg.planned} min`
      }
    } else plan.style.display = 'none'
    // actions — rebuilt only when the mode changes
    const mode = run ? 'run' : started ? 'paused' : 'ready'
    const acts = meter.querySelector('.acts')
    if (acts.dataset.mode !== mode) {
      acts.dataset.mode = mode
      acts.innerHTML = mode === 'run'
        ? `<button class="go" data-act="pause">${ic(I.pause)}Pause</button><button class="sec" data-act="end">${ic(I.stop)}End</button>`
        : mode === 'paused'
          ? `<button class="go" data-act="start">${ic(I.play)}Resume</button><button class="sec icon" data-act="reset" aria-label="Reset">${ic(I.reset)}</button><button class="sec" data-act="end">${ic(I.stop)}End</button>`
          : `<button class="go" data-act="start">${ic(I.play)}Start meeting</button>`
    }
    meter.querySelector('.hint').textContent = mode === 'ready' ? (n ? `${plural(n, 'person', 'people')} · tap Start when everyone’s in` : '') : mode === 'paused' ? 'Paused — the meter is holding still' : ''
    meter.querySelector('.hint').style.display = meter.querySelector('.hint').textContent ? '' : 'none'
    // equivalents
    const f = fxF()
    const q = (sel, v) => { const e = scroller.querySelector(sel); if (e) e.textContent = v }
    q('.eq1', n ? m$(cost / n) : '—')
    q('.eq2', nf1.format(cost / (5 * f)))
    q('.eq3', nf1.format(cost / (20 * f)))
    q('.planlab', !n ? '' : cfg.planned ? `budget ${m$(rph * cfg.planned / 60)}` : 'no end time')
    // milestones (in USD-equivalent steps so ¥ doesn't fire every second)
    const usd = cost / f
    const next = MILES.find((x) => x > mile)
    if (run && next && usd >= next) {
      mile = MILES.filter((x) => x <= usd).pop()
      burst()
      toast(`Just passed ${m$(mile * f)}`)
    }
  }

  // ───────────────────────── one rAF loop (meter + coin burst) ─────────────────────────
  let raf = 0
  const parts = []
  let fxW = 0, fxH = 0
  // the meter only changes once a second: a timer aligned on the running second drives it,
  // the rAF loop runs only while coins are flying
  function loop() {
    raf = 0
    if (ctx.paused || !parts.length) return
    stepFx()
    raf = requestAnimationFrame(loop)
  }
  let secT = 0
  function schedule() {
    clearTimeout(secT); secT = 0
    if (!loaded || ctx.paused || !running()) return
    const wait = 1000 - ((Date.now() - live.runStart) % 1000) + 15
    secT = setTimeout(() => { secT = 0; tick(true); schedule() }, wait)
  }
  const kick = () => { schedule(); if (!raf && !ctx.paused && parts.length) raf = requestAnimationFrame(loop) }
  const stop = () => { cancelAnimationFrame(raf); raf = 0; clearTimeout(secT); secT = 0 }
  cleanups.push(stop)
  cleanups.push(ctx.onPause?.(() => { stop(); parts.length = 0; clearFx() }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { if (!loaded) return; tick(true); kick() }) || (() => {}))
  const onVis = () => { if (document.visibilityState !== 'visible') stop(); else if (loaded && !ctx.paused) { tick(true); kick() } }
  document.addEventListener('visibilitychange', onVis)
  cleanups.push(() => document.removeEventListener('visibilitychange', onVis))

  function clearFx() { const g = fx.getContext('2d'); g && g.clearRect(0, 0, fx.width, fx.height) }
  function burst() {
    if (reduced) return
    const meter = scroller.querySelector('.meter')
    const r = meter?.getBoundingClientRect(), a = app.getBoundingClientRect()
    if (!r) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    fxW = app.clientWidth; fxH = app.clientHeight
    fx.width = fxW * dpr; fx.height = fxH * dpr
    fx.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0)
    const cx = r.left - a.left + r.width / 2, cy = r.top - a.top + r.height * 0.36
    const cols = ['#c8f04a', '#e6ff8a', '#ffd34d', '#ffffff', '#9be15d']
    for (let i = 0; i < 46; i++) {
      const ang = Math.random() * Math.PI * 2, sp = 3 + Math.random() * 6
      parts.push({ x: cx, y: cy, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 3, r: 3 + Math.random() * 4, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, life: 0, max: 60 + Math.random() * 30, c: cols[i % cols.length] })
    }
    kick()
  }
  function stepFx() {
    const g = fx.getContext('2d')
    if (!g) { parts.length = 0; return }
    g.clearRect(0, 0, fxW, fxH)
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]
      p.vy += 0.22; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life++
      if (p.life > p.max || p.y > fxH + 20) { parts.splice(i, 1); continue }
      g.globalAlpha = Math.max(0, 1 - p.life / p.max)
      g.fillStyle = p.c
      g.save(); g.translate(p.x, p.y); g.scale(Math.abs(Math.cos(p.rot)) + 0.15, 1)
      g.beginPath(); g.arc(0, 0, p.r, 0, Math.PI * 2); g.fill(); g.restore()
    }
    g.globalAlpha = 1
    if (!parts.length) g.clearRect(0, 0, fxW, fxH)
  }

  // ───────────────────────── meter actions ─────────────────────────
  function start() {
    if (!people()) { toast('Add who’s in the room first'); openGroup(null); return }
    const now = Date.now()
    live = { ...live, runStart: now, startedAt: live.startedAt ?? now }
    saveLive(); tick(true); kick()
  }
  function pause() {
    if (!running()) return
    const now = Date.now()
    live = { ...live, accCost: costAt(now), accMs: elapsed(now), runStart: null }
    saveLive(); tick(true)
  }
  function reset(silent) {
    const prev = live
    live = { runStart: null, accMs: 0, accCost: 0, startedAt: null }
    mile = 0
    saveLive(); tick(true)
    if (!silent && prev.accMs > 0) toast('Meter reset', () => { live = prev; mile = MILES.filter((x) => x <= costAt() / fxF()).pop() || 0; saveLive(); tick(true); kick() })
  }
  function end() {
    pause()
    const el = elapsed(), cost = costAt()
    if (el < 1000) { reset(true); return }
    openSummary({ ms: el, cost, people: people(), rate: ratePerHour(), start: live.startedAt || Date.now() - el })
  }

  // ───────────────────────── teams ─────────────────────────
  const TEAMS = [
    { name: 'Standup', planned: 15, title: 'Daily standup', g: [['Engineers', 5, 95], ['Product manager', 1, 120]] },
    { name: '1:1', planned: 30, title: 'Weekly 1:1', g: [['Manager', 1, 140], ['Report', 1, 90]] },
    { name: 'Planning', planned: 60, title: 'Sprint planning', g: [['Engineers', 6, 95], ['Product manager', 1, 120], ['Designer', 1, 90], ['Eng manager', 1, 185000, 'year']] },
    { name: 'All-hands', planned: 45, title: 'All-hands', g: [['Team', 40, 70], ['Leadership', 5, 220]] },
    { name: 'Exec offsite', planned: 90, title: 'Exec offsite', g: [['Executives', 6, 350000, 'year'], ['Chief of staff', 1, 160]] }
  ]
  function loadTeam(i) {
    const t = TEAMS[i]; if (!t) return
    checkpoint()
    const prevG = [...groups.values()], prevCfg = { ...cfg }
    for (const g of prevG) { groups.delete(g.id); ctx.store.delete('grp:' + g.id).catch(() => {}) }
    const f = fxF()
    t.g.forEach(([name, count, rate, unit], k) => {
      const g = { id: uid() + k, name, count, rate: Math.round(rate * f), unit: unit || 'hour', color: k, order: k }
      groups.set(g.id, g); put('grp:' + g.id, g)
    })
    cfg = { ...cfg, planned: t.planned, title: running() || elapsed() > 0 ? cfg.title : t.title }
    saveCfg(); renderAll(false)
    toast(`Loaded ${t.name}`, () => {
      checkpoint()
      for (const g of [...groups.values()]) { groups.delete(g.id); ctx.store.delete('grp:' + g.id).catch(() => {}) }
      for (const g of prevG) { groups.set(g.id, g); put('grp:' + g.id, g) }
      cfg = prevCfg; saveCfg(); renderAll(false)
    })
  }

  function clearExamples() {
    checkpoint()
    const gx = [...groups.values()].filter((g) => g.sample), mx = [...meetings.values()].filter((m) => m.sample)
    for (const g of gx) { groups.delete(g.id); del('grp:' + g.id) }
    for (const m of mx) { meetings.delete(m.id); del('mtg:' + m.id) }
    // examples were "make it yours" — anything the user changed on one is kept
    renderAll(false)
    toast('Examples cleared', () => {
      for (const g of gx) { groups.set(g.id, g); put('grp:' + g.id, g) }
      for (const m of mx) { meetings.set(m.id, m); put('mtg:' + m.id, m) }
      renderAll(false)
    })
  }

  function step(id, d) {
    const g = groups.get(id); if (!g) return
    const n = Math.max(0, Math.min(999, (Number(g.count) || 0) + d))
    if (n === g.count) return
    if (n === 0) { removeGroup(id); return }
    checkpoint()
    const ng = { ...g, count: n }; delete ng.sample
    groups.set(id, ng); put('grp:' + id, ng)
    // light update of the row so the stepper doesn't flash
    const row = scroller.querySelector(`.grp[data-id="${CSS.escape(id)}"]`)
    if (row) {
      row.querySelector('output').textContent = n
      const av = row.querySelector('.av'); av.innerHTML = esc(initials(ng.name)) + (n > 1 ? `<em>${n}</em>` : '')
      row.querySelector('.gi small').textContent = groupLine(ng)
      const lab = row.closest('.after').querySelectorAll('.row-l span')[1]
      if (lab) lab.textContent = `${plural(people(), 'person', 'people')} · ${m$(ratePerHour())}/h`
      av.animate?.([{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' })
    }
    tick(true)
  }
  function removeGroup(id) {
    const g = groups.get(id); if (!g) return
    checkpoint()
    groups.delete(id); del('grp:' + id)
    renderAll(false)
    toast(`${g.name} left the meeting`, () => { checkpoint(); groups.set(id, g); put('grp:' + id, g); renderAll(false) })
  }

  // ───────────────────────── sheets ─────────────────────────
  let closeT = 0, sheet = null
  function openSheet(html, s) {
    clearTimeout(closeT)
    sheet = s
    sbody.innerHTML = html
    sbody.scrollTop = 0
    panel.style.transform = ''
    layer.classList.add('show')
    void layer.offsetWidth
    layer.classList.add('open')
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    if (sheet?.kind === 'summary') setTimeout(() => toast('Meeting paused — tap End again to save it'), 360)
    layer.classList.remove('open')
    panel.style.transform = ''
    document.activeElement?.blur?.()
    sheet = null
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, reduced ? 0 : 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  const head = (t) => `<div class="shd"><b>${t}</b><button data-s="close" aria-label="Close">${ic(I.x)}</button></div>`

  const ROLE_PRESETS = [['Engineer', 95], ['Designer', 90], ['Product manager', 120], ['Manager', 140], ['Executive', 250], ['Contractor', 75], ['Intern', 30]]
  function openGroup(id) {
    const g = id ? groups.get(id) : null
    const s = { kind: 'group', id, count: g ? g.count : 1, unit: g ? g.unit : 'hour', color: g ? (g.color ?? 0) : groups.size % 6 }
    const f = fxF()
    openSheet(`${head(g ? 'Edit role' : 'Add a role')}
${g ? '' : `<div class="lbl">Quick pick</div><div class="chips">${ROLE_PRESETS.map(([n, r]) => `<button class="chip" data-rp="${esc(n)}" data-rr="${Math.round(r * f)}">${esc(n)}</button>`).join('')}</div>`}
<div class="lbl">Role</div><input class="in" data-f="name" maxlength="40" enterkeyhint="next" placeholder="e.g. Engineers" value="${esc(g?.name || '')}">
<div class="lbl">How many people</div><div class="bigstp"><button data-s="dec" aria-label="One less">${ic(I.minus)}</button><output data-f="count">${s.count}</output><button data-s="inc" aria-label="One more">${ic(I.plus)}</button></div>
<div class="lbl">Pay, each</div><div class="rrow"><input class="in" data-f="rate" inputmode="decimal" enterkeyhint="done" placeholder="${s.unit === 'year' ? Math.round(120000 * f) : Math.round(90 * f)}" value="${g ? esc(String(g.rate)) : ''}">
<div class="seg useg" style="flex:none;width:170px"><button data-u="hour" class="${s.unit === 'hour' ? 'on' : ''}">/ hour</button><button data-u="year" class="${s.unit === 'year' ? 'on' : ''}">/ year</button></div></div>
<div class="sinfo rinfo"></div>
<div class="sact">${g ? `<button class="del" data-s="delete">${ic(I.trash)}Remove</button>` : ''}<button class="save" data-s="save">${g ? 'Save' : 'Add to meeting'}</button></div>`, s)
    updRateInfo()
    if (!g) setTimeout(() => { if (sheet === s) sbody.querySelector('[data-f=name]')?.focus({ preventScroll: true }) }, 360)
  }
  function updRateInfo() {
    if (sheet?.kind !== 'group') return
    const r = num(sbody.querySelector('[data-f=rate]')?.value)
    const h = sheet.unit === 'year' ? r / HOURS_YEAR : r
    const el = sbody.querySelector('.rinfo')
    if (el) el.innerHTML = r > 0 ? `${sheet.unit === 'year' ? `≈ <b>${mExact(h)}</b> an hour · ` : ''}${sheet.count > 1 ? `<b>${mExact(h * sheet.count * (cfg.overhead || 1))}</b> an hour for all ${sheet.count}` : `<b>${mExact(h * (cfg.overhead || 1) / 60)}</b> a minute`}${cfg.overhead > 1 ? ' with overhead' : ''}` : 'Use an hourly rate, or switch to a yearly salary.'
  }
  function saveGroup() {
    const s = sheet
    const name = (sbody.querySelector('[data-f=name]')?.value || '').trim().slice(0, 40)
    const rate = num(sbody.querySelector('[data-f=rate]')?.value)
    if (!name) { sbody.querySelector('[data-f=name]')?.focus(); toast('Give the role a name'); return }
    if (!(rate > 0)) { sbody.querySelector('[data-f=rate]')?.focus(); toast('Add a rate or salary'); return }
    checkpoint()
    const old = s.id ? groups.get(s.id) : null
    const g = { id: s.id || uid(), name, count: s.count, rate: Math.round(rate * 100) / 100, unit: s.unit, color: s.color, order: old ? old.order : Math.max(-1, ...[...groups.values()].map((x) => x.order ?? 0)) + 1 }
    groups.set(g.id, g); put('grp:' + g.id, g)
    closeSheet(); renderAll(false); tick(true)
  }

  function openSettings() {
    const s = { kind: 'settings', currency: cfg.currency, overhead: cfg.overhead || 1 }
    openSheet(`${head('Meeting settings')}
<div class="lbl">Meeting name</div><input class="in" data-f="title" maxlength="60" enterkeyhint="done" value="${esc(cfg.title || '')}" placeholder="Weekly sync">
<div class="lbl">Currency</div><div class="chips">${CURS.map((c) => `<button class="chip ${c.c === s.currency ? 'on' : ''}" data-cur="${c.c}">${curLabel(c.c)}</button>`).join('')}</div>
<div class="sinfo">Switching currency doesn’t convert your rates — it only changes the symbol.</div>
<div class="lbl">True cost of pay</div><div class="seg oseg">${[[1, 'Pay only'], [1.25, '+25%'], [1.4, '+40%']].map(([v, l]) => `<button data-oh="${v}" class="${s.overhead === v ? 'on' : ''}">${l}</button>`).join('')}</div>
<div class="sinfo">Benefits, payroll taxes and office space usually add 25–40% on top of salary.</div>
<div class="sact"><button class="save" data-s="save-settings">Done</button></div>`, s)
  }
  function saveSettings() {
    const s = sheet
    const title = (sbody.querySelector('[data-f=title]')?.value || '').trim().slice(0, 60)
    checkpoint()
    cfg = { ...cfg, title: title || 'Untitled meeting', currency: s.currency, overhead: s.overhead }
    fmtCache.clear(); saveCfg(); closeSheet(); renderAll(false)
  }

  function openSummary(m) {
    const s = { kind: 'summary', m }
    const f = fxF()
    openSheet(`${head('Meeting ended')}
<div class="sum"><small>That meeting cost</small><b>${mExact(m.cost)}</b>
<div class="sg"><div><strong>${clock(m.ms)}</strong><span>long</span></div><div><strong>${m.people ? m$(m.cost / m.people) : '—'}</strong><span>per person</span></div><div><strong>${nf1.format(m.cost / (5 * f))}</strong><span>coffees</span></div></div></div>
<div class="lbl">Save as</div><input class="in" data-f="mtitle" maxlength="60" enterkeyhint="done" value="${esc(cfg.title || 'Meeting')}">
<div class="sact"><button class="del" data-s="discard">${ic(I.trash)}Discard</button><button class="save" data-s="save-mtg">Save to history</button></div>`, s)
  }
  function saveMeeting(keep) {
    const m = sheet.m
    if (keep) {
      const title = (sbody.querySelector('[data-f=mtitle]')?.value || '').trim().slice(0, 60) || cfg.title || 'Meeting'
      const rec = { id: uid(), title, start: m.start, end: m.start + m.ms, ms: m.ms, cost: Math.round(m.cost * 100) / 100, people: m.people, rate: Math.round(m.rate * 100) / 100, currency: cfg.currency }
      meetings.set(rec.id, rec); put('mtg:' + rec.id, rec)
    }
    sheet = null; closeSheet(); reset(true); renderAll(false)
    if (keep) { toast('Saved to history'); setTimeout(() => { const h = scroller.querySelector('.wk'); if (h) h.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' }) }, 380) } else toast('Meeting discarded')
  }

  function openMeeting(id) {
    const m = meetings.get(id); if (!m) return
    const c = m.currency || 'USD'
    openSheet(`${head(esc(m.title || 'Meeting'))}
<div class="sum"><small>${esc(fmtDay.format(m.start))} · ${esc(fmtTime.format(m.start))}</small><b>${money(m.cost, c, curFrac(c))}</b>
<div class="sg"><div><strong>${clock(m.ms)}</strong><span>long</span></div><div><strong>${nf.format(m.people || 0)}</strong><span>people</span></div><div><strong>${money(m.rate || 0, c, 0)}</strong><span>per hour</span></div></div></div>
<div class="sact"><button class="del" data-s="del-mtg">${ic(I.trash)}Delete</button><button class="save" data-s="close">Close</button></div>`, { kind: 'meeting', id })
  }

  sbody.addEventListener('input', (e) => { if (e.target.matches('[data-f=rate]')) updRateInfo() })
  sbody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return
    if (e.target.matches('[data-f=name]')) { e.preventDefault(); sbody.querySelector('[data-f=rate]')?.focus() }
    else if (e.target.matches('[data-f=rate]')) { e.preventDefault(); saveGroup() }
    else if (e.target.matches('[data-f=title]')) { e.preventDefault(); saveSettings() }
    else if (e.target.matches('[data-f=mtitle]')) { e.preventDefault(); saveMeeting(true) }
  })
  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !sheet) return
    const s = sheet
    if (b.dataset.rp) {
      sbody.querySelector('[data-f=name]').value = b.dataset.rp
      sbody.querySelector('[data-f=rate]').value = b.dataset.rr
      s.unit = 'hour'; sbody.querySelectorAll('.useg button').forEach((x) => x.classList.toggle('on', x.dataset.u === 'hour'))
      sbody.querySelectorAll('[data-rp]').forEach((x) => x.classList.toggle('on', x === b))
      updRateInfo(); return
    }
    if (b.dataset.u) {
      if (s.unit !== b.dataset.u) {
        const inp = sbody.querySelector('[data-f=rate]'), r = num(inp.value)
        if (r > 0) inp.value = String(b.dataset.u === 'year' ? Math.round(r * HOURS_YEAR / 1000) * 1000 : Math.round(r / HOURS_YEAR * 100) / 100)
        s.unit = b.dataset.u
        sbody.querySelectorAll('.useg button').forEach((x) => x.classList.toggle('on', x === b))
        updRateInfo()
      }
      return
    }
    if (b.dataset.cur) { s.currency = b.dataset.cur; sbody.querySelectorAll('[data-cur]').forEach((x) => x.classList.toggle('on', x === b)); return }
    if (b.dataset.oh) { s.overhead = Number(b.dataset.oh); sbody.querySelectorAll('[data-oh]').forEach((x) => x.classList.toggle('on', x === b)); return }
    const a = b.dataset.s
    if (a === 'close') closeSheet()
    else if (a === 'inc' || a === 'dec') { s.count = Math.max(1, Math.min(999, s.count + (a === 'inc' ? 1 : -1))); sbody.querySelector('[data-f=count]').textContent = s.count; updRateInfo() }
    else if (a === 'save') saveGroup()
    else if (a === 'delete') { closeSheet(); removeGroup(s.id) }
    else if (a === 'save-settings') saveSettings()
    else if (a === 'save-mtg') saveMeeting(true)
    else if (a === 'discard') saveMeeting(false)
    else if (a === 'del-mtg') {
      const m = meetings.get(s.id); closeSheet()
      if (!m) return
      meetings.delete(m.id); del('mtg:' + m.id); renderAll(false)
      toast('Meeting deleted', () => { meetings.set(m.id, m); put('mtg:' + m.id, m); renderAll(false) })
    }
  })
  let scrimDown = false
  const scrim = layer.querySelector('.scrim')
  scrim.addEventListener('pointerdown', () => { scrimDown = true })
  scrim.addEventListener('click', () => {
    if (!scrimDown) return
    scrimDown = false
    closeSheet()
  })
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to top
  let drag = null
  function dragStart(e, fromBody) {
    if (fromBody && (sbody.scrollTop > 0 || e.target.closest('input,.seg,.chips,button'))) return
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
    if (d.dy > 110 || (v > 0.6 && d.dy > 30)) {
      closeSheet()
    } else panel.style.transform = ''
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

  // ───────────────────────── main clicks ─────────────────────────
  scroller.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return
    if (b.dataset.act === 'retry') { scroller.innerHTML = '<div class="sk" style="height:300px;border-radius:28px;margin-top:40px"></div>'; load(); return }
    if (!loaded) return
    if (b.dataset.inc) return step(b.dataset.inc, 1)
    if (b.dataset.dec) return step(b.dataset.dec, -1)
    if (b.dataset.edit) return openGroup(b.dataset.edit)
    if (b.dataset.mtg) return openMeeting(b.dataset.mtg)
    if (b.dataset.team) return loadTeam(Number(b.dataset.team))
    if (b.dataset.plan != null) {
      cfg = { ...cfg, planned: Number(b.dataset.plan) }; saveCfg()
      scroller.querySelectorAll('.plan-seg button').forEach((x) => x.classList.toggle('on', x === b))
      tick(true); return
    }
    const a = b.dataset.act
    if (a === 'start') start()
    else if (a === 'pause') pause()
    else if (a === 'end') end()
    else if (a === 'reset') reset(false)
    else if (a === 'add') openGroup(null)
    else if (a === 'settings') openSettings()
    else if (a === 'clear-ex') clearExamples()
    else if (a === 'more') { histAll = !histAll; renderAll(false) }
  })

  try { const ro = new ResizeObserver(sizeCheck); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}
  sizeCheck()

  // ───────────────────────── go ─────────────────────────
  await load()
}
