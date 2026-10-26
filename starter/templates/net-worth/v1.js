// nexow:mobile-ready
// Net Worth — a personal balance sheet. List what you own and what you owe, keep the balances
// current, and the widget logs one snapshot per month so the "ink card" chart shows how the
// gap between assets (bars up) and debts (bars down) moves, with net worth drawn as a brass
// line through them. Scrub the chart to read any month.
//
// STORAGE (ctx.store)
//   acct:<id>  -> { id, kind: 'asset' | 'debt', type, name, bal (>= 0), at: ms of last edit,
//                   sample?: true on the first-run examples }      one key per account
//   snapshots  -> { v: 1, months: { 'YYYY-MM': { a, l, at, s?: sample, del?: tombstone } } }
//                 ONE bounded key (≤ 120 months) — a time series never gets a key per sample.
//                 Writes re-read the stored value and merge month by month on `at`, so two
//                 devices editing different months don't clobber each other.
//   settings   -> { cur: 'USD' | 'EUR' | … }   display currency (symbol only, no conversion)
//   meta       -> { seeded: true }             examples are only ever added once
// ctx.state keeps UI prefs only: range ('6' | '12' | '36' | 'all'), hide (blur amounts), all.
// No bank connection and no ctx.data: every number is typed by the user. ctx.store keeps it private
// to this user (synced across their devices); nothing is shared or sent to a third party.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('nww')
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
  let dark = false
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: an ink-navy "statement card" with brass for the net line, sea green for what
    // you own, rose for what you owe. Warm paper behind it in light, deep ink in dark.
    const bg = dark ? mix(bg0, '#0b1020', 0.6) : mix(bg0, '#f1ece2', 0.85)
    const sf = dark ? mix(bg, '#ffffff', 0.055) : '#fffdf9'
    const brass = dark ? '#f2c46b' : '#9a6412'
    const as = dark ? '#53d3a3' : '#13845f'
    const li = dark ? '#ff8399' : '#c93a55'
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#fffdf9', '#7a5a2a', 0.07),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.48),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#fffdf9', '#3a2a10', 0.1),
      '--brass': brass,
      '--brass-soft': dark ? mix(bg, brass, 0.18) : mix('#fffdf9', brass, 0.12),
      '--as': as,
      '--li': li,
      '--as-soft': dark ? mix(bg, as, 0.2) : mix('#ffffff', as, 0.12),
      '--li-soft': dark ? mix(bg, li, 0.2) : mix('#ffffff', li, 0.11),
      '--ink1': dark ? '#1a2644' : '#14203d',
      '--ink2': dark ? '#0f172c' : '#1f3360',
      '--ink-b': dark ? '1px solid rgba(255,255,255,.09)' : '1px solid transparent',
      '--btn': dark ? '#f2c46b' : '#14203d',
      '--btn-ink': dark ? '#1b1405' : '#fdf3dc',
      '--chip-ink': dark ? '#0b1020' : '#ffffff',
      '--toast': dark ? '#26304a' : '#14203d',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(60,40,10,.05), 0 8px 26px rgba(60,40,10,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(20,24,40,.34)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const CURS = [['USD', 'US dollar'], ['EUR', 'Euro'], ['GBP', 'British pound'], ['CAD', 'Canadian dollar'], ['AUD', 'Australian dollar'], ['CHF', 'Swiss franc'], ['JPY', 'Japanese yen'], ['INR', 'Indian rupee']]
  let cur = 'USD'
  let fmtFull, fmtCmp
  function setCur(c) {
    cur = CURS.some((x) => x[0] === c) ? c : 'USD'
    fmtFull = new Intl.NumberFormat(LOC, { style: 'currency', currency: cur, maximumFractionDigits: 0, minimumFractionDigits: 0 })
    fmtCmp = new Intl.NumberFormat(LOC, { style: 'currency', currency: cur, notation: 'compact', maximumFractionDigits: 1 })
  }
  setCur('USD')
  const pad = (n) => String(n).padStart(2, '0')
  const monOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
  const parseMon = (m) => { const [y, mo] = String(m).split('-').map(Number); return new Date(y || 2000, (mo || 1) - 1, 1) }
  const validMon = (m) => /^\d{4}-\d{2}$/.test(String(m || ''))
  const addMon = (m, n) => { const d = parseMon(m); return monOf(new Date(d.getFullYear(), d.getMonth() + n, 1)) }
  const monDiff = (a, b) => { const x = parseMon(a), y = parseMon(b); return (y.getFullYear() - x.getFullYear()) * 12 + y.getMonth() - x.getMonth() }
  const curMon = () => monOf(new Date())
  const fmtMonL = new Intl.DateTimeFormat(LOC, { month: 'long', year: 'numeric' })
  const fmtMonS = new Intl.DateTimeFormat(LOC, { month: 'short' })
  const fmtMonSY = new Intl.DateTimeFormat(LOC, { month: 'short', year: 'numeric' })
  const fmtMonOnly = new Intl.DateTimeFormat(LOC, { month: 'long' })
  const nf0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const pct = new Intl.NumberFormat(LOC, { style: 'percent', maximumFractionDigits: 1 })
  const pct0 = new Intl.NumberFormat(LOC, { style: 'percent', maximumFractionDigits: 0 })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const MASK = '••••••'
  let hide = !!ctx.state?.hide
  const money = (v) => (hide ? MASK : fmtFull.format(Math.round(v)).replace('-', '−'))
  const moneyC = (v) => (hide ? '•••' : fmtCmp.format(v).replace('-', '−'))
  const signed = (v) => (hide ? MASK : (v > 0.5 ? '+' : v < -0.5 ? '−' : '±') + fmtFull.format(Math.abs(Math.round(v))))
  const ago = (ms) => {
    if (!ms) return ''
    const d = Math.floor((Date.now() - ms) / 864e5)
    return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 45 ? `${d}d ago` : `${Math.round(d / 30)}mo ago`
  }
  const uid = () => (crypto?.randomUUID ? crypto.randomUUID().slice(0, 12) : Math.random().toString(36).slice(2, 14))
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-2.8 3.4M6.4 7.6A16 16 0 0 0 2.5 12S6 18 12 18a9 9 0 0 0 4.1-1"/><path d="M9.9 10a3 3 0 0 0 4.1 4.1"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    chev: '<path d="M8 10l4 4 4-4"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    camera: '<path d="M4 8.5h3l1.6-2.5h6.8L17 8.5h3v10.5H4z"/><circle cx="12" cy="13.5" r="3.2"/>',
    scale: '<path d="M12 4v16M5 20h14M6 8h12M6 8l-3 7a3 3 0 0 0 6 0zM18 8l-3 7a3 3 0 0 0 6 0z"/>',
    cash: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v5M18 9.5v5"/>',
    invest: '<path d="M3.5 19.5h17M5 15l4.5-4.5 3.5 3.5L20 7M15.5 7H20v4.5"/>',
    retire: '<path d="M12 3a8.5 8.5 0 0 1 8.5 8.5h-17A8.5 8.5 0 0 1 12 3zM12 11.5V19a2 2 0 0 1-4 0"/>',
    home: '<path d="M3.5 11L12 4l8.5 7M6 9.5V20h12V9.5M10 20v-5.5h4V20"/>',
    car: '<path d="M4 16.5V12l2-5h12l2 5v4.5M4 16.5h16M4 16.5V19h3v-2.5M17 16.5V19h3v-2.5M4 12h16"/><circle cx="7.5" cy="14.2" r=".6"/><circle cx="16.5" cy="14.2" r=".6"/>',
    coin: '<path d="M12 2.8l8 4.6v9.2l-8 4.6-8-4.6V7.4z"/><path d="M9.5 9.5h3.7a1.8 1.8 0 0 1 0 3.6H9.5h4a1.8 1.8 0 0 1 0 3.6H9.5zM11 8v1.5M11 16.7v1.5"/>',
    gem: '<path d="M6 4h12l3.5 5L12 20.5 2.5 9z"/><path d="M2.5 9h19M9 4l-1.5 5L12 20.5 16.5 9 15 4"/>',
    card: '<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M2.5 10h19M6 15h4"/>',
    doc: '<path d="M6.5 3h8l4 4v14h-12zM14.5 3v4h4M9.5 12h5M9.5 16h5"/>',
    cap: '<path d="M2.5 9.5L12 5l9.5 4.5L12 14z"/><path d="M6.5 11.5V16c3 2.5 8 2.5 11 0v-4.5M21.5 9.5v5"/>',
    box: '<path d="M3.5 7.5L12 3.5l8.5 4v9L12 20.5l-8.5-4z"/><path d="M3.5 7.5L12 11.5l8.5-4M12 11.5v9"/>'
  }
  const TYPES = {
    asset: [['cash', 'Cash', 'cash', 'Checking'], ['invest', 'Investments', 'invest', 'Brokerage'], ['retire', 'Retirement', 'retire', '401(k)'], ['property', 'Property', 'home', 'Home'], ['vehicle', 'Vehicle', 'car', 'Car'], ['crypto', 'Crypto', 'coin', 'Bitcoin'], ['other', 'Other', 'gem', 'Watch collection']],
    debt: [['mortgage', 'Mortgage', 'home', 'Mortgage'], ['card', 'Credit card', 'card', 'Visa card'], ['loan', 'Loan', 'doc', 'Car loan'], ['student', 'Student loan', 'cap', 'Student loan'], ['other', 'Other', 'box', 'Family loan']]
  }
  const typeOf = (kind, t) => TYPES[kind]?.find((x) => x[0] === t) || TYPES[kind]?.[TYPES[kind].length - 1] || TYPES.asset[6]
  const MILESTONES = [0, 10e3, 25e3, 50e3, 100e3, 250e3, 500e3, 1e6, 2e6, 5e6, 10e6]

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'nw-app'
  app.innerHTML = `
<style>
#root.nww{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.nww>#nw-app{overflow:hidden!important;min-height:0}
#nw-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#nw-app *{box-sizing:border-box}
#root #nw-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s}
#root #nw-app svg{max-height:none!important;max-width:none!important}
#root #nw-app h1,#root #nw-app h2,#root #nw-app h3,#root #nw-app p,#root #nw-app label,#root #nw-app li{overflow-wrap:normal}
#root #nw-app :is(.add,.pill,.cta,.seg button,.tchip,.qa,.save,.del,.iconbtn,.acct,.snaprow,.more,.ghost,.addrow,.st,.currow,.kind button):active{transform:scale(.965)}
#nw-app .ic{width:20px;height:20px;flex:none}
#nw-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#nw-app .hd{display:flex;align-items:center;gap:8px;padding:2px 2px 0}
#nw-app .hd .t{flex:1;min-width:0}
#nw-app .hd small{display:block;font-size:13px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app h1{margin:0;font-size:clamp(24px,7.4vw,30px);line-height:1.08;font-weight:800;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #nw-app .iconbtn{width:40px;height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none}
#root #nw-app .curbtn{height:40px;padding:0 12px;border-radius:20px;background:var(--sf2);color:var(--tx);font-weight:750;font-size:13.5px;flex:none;letter-spacing:.02em}
#root #nw-app .add{width:46px;height:46px;border-radius:23px;flex:none;display:grid;place-items:center;background:var(--btn);color:var(--btn-ink);box-shadow:0 6px 16px rgba(20,32,61,.28)}
#nw-app .add .ic{width:23px;height:23px}
/* hero statement card */
#nw-app .hero{position:relative;margin-top:14px;padding:16px 16px 12px;border-radius:26px;color:#f4f1ea;background:linear-gradient(155deg,var(--ink2),var(--ink1) 62%);border:var(--ink-b);box-shadow:0 14px 34px rgba(16,26,52,.26);overflow:hidden;overflow:clip;animation:nw-in .5s both}
#nw-app .hero::before{content:"";position:absolute;right:-90px;top:-110px;width:280px;height:240px;border-radius:50%;background:radial-gradient(closest-side,rgba(242,196,107,.22),transparent);pointer-events:none}
#nw-app .hero::after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(135deg,rgba(255,255,255,.018) 0 2px,transparent 2px 9px);pointer-events:none}
#nw-app .hero>*{position:relative;z-index:1}
#nw-app .htop{display:flex;align-items:center;gap:8px}
#nw-app .htop .k{flex:1;font-size:12px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:#f2c46b;white-space:nowrap}
#nw-app .htop .k i{font-style:normal;margin-left:6px;padding:1px 6px;border-radius:6px;background:rgba(242,196,107,.16);font-size:10.5px;letter-spacing:.06em}
#root #nw-app .hero .iconbtn{width:36px;height:36px;border-radius:18px;background:rgba(255,255,255,.09);color:rgba(255,255,255,.8)}
#nw-app .big{display:block;margin-top:4px;font-size:clamp(40px,12.4vw,50px);font-weight:820;letter-spacing:-.045em;line-height:1.02;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .big.neg{color:#ffb3c0}
#nw-app .dl{display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap}
#nw-app .chg{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border-radius:14px;font-size:13.5px;font-weight:750;white-space:nowrap;background:rgba(255,255,255,.1);color:#fff}
#nw-app .chg .ic{width:15px;height:15px}
#nw-app .chg.g{background:rgba(83,211,163,.16);color:#7be6bd}
#nw-app .chg.b{background:rgba(255,131,153,.16);color:#ffa3b3}
#nw-app .dl small{font-size:12.5px;font-weight:600;color:rgba(255,255,255,.58);white-space:nowrap}
#nw-app .chartbox{position:relative;margin:12px -4px 0;height:172px;touch-action:pan-y}
#nw-app .chartbox svg{display:block;width:100%;height:172px;overflow:visible}
#nw-app .chartbox .msg{position:absolute;inset:0;display:grid;place-items:center;text-align:center;color:rgba(255,255,255,.6);font-size:13.5px;font-weight:600;padding:0 26px}
#nw-app .anim .bars rect{transform-box:fill-box;animation:nw-grow .7s cubic-bezier(.2,.8,.2,1) both}
#nw-app .anim .bars .up{transform-origin:50% 100%}
#nw-app .anim .bars .dn{transform-origin:50% 0}
#nw-app .anim .nline{stroke-dasharray:1;animation:nw-draw 1.1s .25s cubic-bezier(.3,.7,.2,1) both}
#nw-app .anim .ndot{animation:nw-fade .4s 1.1s both}
#nw-app .anim .narea{animation:nw-fade .8s .5s both}
#nw-app .tip{position:absolute;top:-8px;z-index:3;padding:7px 10px;border-radius:12px;background:#fdf6e6;color:#1a1a1a;font-size:12.5px;font-weight:650;line-height:1.3;white-space:nowrap;pointer-events:none;opacity:0;transform:translateY(4px);transition:opacity .15s,transform .15s;box-shadow:0 8px 22px rgba(0,0,0,.28)}
#nw-app .tip.on{opacity:1;transform:none}
#nw-app .tip b{display:block;font-size:14px;font-weight:800}
#nw-app .tip small{display:block;font-size:11.5px;font-weight:650;color:#6b6250}
#nw-app .tip u{text-decoration:none;color:#13845f}
#nw-app .tip s{text-decoration:none;color:#c93a55}
#nw-app .hfoot{display:flex;align-items:center;gap:10px;margin-top:6px}
#nw-app .legend{flex:1;min-width:0;display:flex;gap:10px;font-size:11.5px;font-weight:650;color:rgba(255,255,255,.6);white-space:nowrap;overflow:hidden}
#nw-app .legend span{display:flex;align-items:center;gap:5px}
#nw-app .legend i+i{margin-left:-3px}
#nw-app .legend i{width:8px;height:8px;border-radius:2px;background:#53d3a3}
#nw-app .legend i.l{background:#ff8399}
#nw-app .legend i.n{width:14px;height:3px;border-radius:2px;background:#f2c46b}
#nw-app .seg{display:flex;padding:3px;border-radius:13px;background:rgba(255,255,255,.08);flex:none}
#root #nw-app .seg button{height:28px;min-width:0;padding:0 9px;border-radius:10px;font-size:12.5px;font-weight:750;color:rgba(255,255,255,.62)}
#root #nw-app .seg button.on{background:rgba(255,255,255,.16);color:#fff}
/* banner + nudge */
#nw-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--brass-soft);font-size:13.5px;font-weight:600;animation:nw-in .45s both}
#nw-app .banner span{flex:1;min-width:0;line-height:1.3}
#root #nw-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--brass);font-weight:750;font-size:13.5px;flex:none;box-shadow:var(--shadow)}
#nw-app .nudge{display:flex;align-items:center;gap:12px;margin-top:12px;padding:12px 12px 12px 14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:nw-in .45s both}
#nw-app .nudge .ico{width:38px;height:38px;border-radius:13px;display:grid;place-items:center;background:var(--brass-soft);color:var(--brass);flex:none}
#nw-app .nudge .tx{flex:1;min-width:0}
#nw-app .nudge b{display:block;font-size:15px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .nudge small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #nw-app .pill{height:40px;padding:0 16px;border-radius:20px;background:var(--btn);color:var(--btn-ink);font-weight:750;font-size:14px;flex:none}
/* balance card */
#nw-app .card{margin-top:14px;padding:14px 14px 14px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:nw-in .5s both}
#nw-app .card h3{margin:0;font-size:17px;font-weight:800;letter-spacing:-.01em}
#nw-app .owe{display:flex;justify-content:space-between;gap:10px;margin-top:10px}
#nw-app .owe div{min-width:0}
#nw-app .owe small{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#nw-app .owe small i{width:8px;height:8px;border-radius:2px;background:var(--as)}
#nw-app .owe .r{text-align:right}
#nw-app .owe .r small{justify-content:flex-end}
#nw-app .owe .r small i{background:var(--li)}
#nw-app .owe b{display:block;margin-top:3px;font-size:21px;font-weight:800;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .split{display:flex;gap:3px;height:14px;margin-top:10px;border-radius:7px;overflow:hidden;background:var(--sf2)}
#nw-app .split i{display:block;height:100%;transition:flex-grow .8s cubic-bezier(.2,.8,.2,1)}
#nw-app .split .a{background:var(--as)}
#nw-app .split .l{background:var(--li)}
#nw-app .mix{display:flex;height:8px;margin-top:14px;border-radius:4px;overflow:hidden;gap:2px}
#nw-app .mix i{display:block;height:100%}
#nw-app .mixl{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;margin-top:10px}
#nw-app .mixl span{display:flex;align-items:center;gap:7px;min-width:0;font-size:13px;font-weight:600;color:var(--mu);white-space:nowrap}
#nw-app .mixl span i{width:9px;height:9px;border-radius:3px;flex:none}
#nw-app .mixl span em{font-style:normal;overflow:hidden;text-overflow:ellipsis}
#nw-app .mixl span b{margin-left:auto;color:var(--tx);font-weight:750}
/* stats */
#nw-app .stats{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}
#nw-app .st{display:block;padding:13px 14px 12px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0;animation:nw-in .5s both}
#nw-app .st .k{display:block;font-size:12px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .st .v{display:block;margin-top:6px;font-size:21px;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .st .v.g{color:var(--as)}
#nw-app .st .v.b{color:var(--li)}
#nw-app .st .s{display:block;margin-top:2px;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .st .bar{display:block;height:6px;margin-top:8px;border-radius:3px;background:var(--sf2);overflow:hidden}
#nw-app .st .bar i{display:block;height:100%;border-radius:3px;background:var(--li);transform-origin:left;animation:nw-bar .9s cubic-bezier(.2,.8,.2,1) both}
/* account lists */
#nw-app .sec{display:flex;align-items:baseline;gap:8px;margin:22px 4px 8px}
#nw-app .sec h3{flex:1;margin:0;font-size:19px;font-weight:800;letter-spacing:-.015em}
#nw-app .sec small{font-size:14px;color:var(--tx);font-weight:750;white-space:nowrap}
#nw-app .sec small.a{color:var(--as)}
#nw-app .sec small.l{color:var(--li)}
#nw-app .list{border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:nw-in .5s both}
#root #nw-app .acct{display:flex;align-items:center;gap:12px;width:100%;min-height:64px;padding:10px 14px;text-align:left;animation:nw-in .45s both}
#root #nw-app .list>*+*{border-top:1px solid var(--hair)}
#nw-app .acct .ti{width:40px;height:40px;border-radius:13px;display:grid;place-items:center;flex:none;background:var(--as-soft);color:var(--as)}
#nw-app .acct.debt .ti{background:var(--li-soft);color:var(--li)}
#nw-app .acct .mid{flex:1;min-width:0}
#nw-app .acct .nm{display:flex;align-items:center;gap:6px;font-size:15.5px;font-weight:750;white-space:nowrap;overflow:hidden}
#nw-app .acct .nm span{overflow:hidden;text-overflow:ellipsis}
#nw-app .acct .ex{flex:none;padding:0 5px;border-radius:5px;background:var(--brass-soft);color:var(--brass);font-size:10px;font-weight:800;letter-spacing:.04em}
#nw-app .acct .sh{display:block;height:4px;margin-top:6px;border-radius:2px;background:var(--sf2);overflow:hidden}
#nw-app .acct .sh i{display:block;height:100%;border-radius:2px;background:var(--as);opacity:.75}
#nw-app .acct.debt .sh i{background:var(--li)}
#nw-app .acct .cap{display:block;margin-top:4px;font-size:12px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .acct .bv{flex:none;text-align:right;line-height:1.2}
#nw-app .acct .bv b{display:block;font-size:16px;font-weight:800;white-space:nowrap}
#nw-app .acct.debt .bv b{color:var(--li)}
#nw-app .acct .bv small{display:block;font-size:12px;color:var(--mu);font-weight:650;white-space:nowrap}
#nw-app .acct .paid{color:var(--as)!important}
#root #nw-app .addrow{display:flex;align-items:center;gap:10px;width:100%;height:52px;padding:0 14px;color:var(--brass);font-weight:750;font-size:14.5px}
#nw-app .addrow .ic{width:18px;height:18px}
/* snapshots */
#root #nw-app .snaprow{display:flex;align-items:center;gap:12px;width:100%;min-height:54px;padding:8px 14px;text-align:left}
#nw-app .snaprow .mo{width:76px;flex:none;line-height:1.15}
#nw-app .snaprow .mo b{display:block;font-size:15px;font-weight:800}
#nw-app .snaprow .mo small{display:block;font-size:12px;color:var(--mu);font-weight:650}
#nw-app .snaprow .sb{flex:1;min-width:0;height:8px;border-radius:4px;background:var(--sf2);overflow:hidden}
#nw-app .snaprow .sb i{display:block;height:100%;border-radius:4px;background:linear-gradient(90deg,color-mix(in srgb,var(--brass) 55%,transparent),var(--brass))}
#nw-app .snaprow .sv{flex:none;width:104px;text-align:right;line-height:1.2}
#nw-app .snaprow .sv b{display:block;font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .snaprow .sv small{display:block;font-size:12px;font-weight:700;white-space:nowrap;color:var(--mu)}
#nw-app .snaprow .sv small.g{color:var(--as)}
#nw-app .snaprow .sv small.b{color:var(--li)}
#root #nw-app .more{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:48px;color:var(--brass);font-weight:750;font-size:14px}
#nw-app .more .ic{width:18px;height:18px;transition:transform .2s}
#nw-app .more.up .ic{transform:rotate(180deg)}
#nw-app .note{margin:16px 8px 0;font-size:12px;color:var(--mu);text-align:center;line-height:1.45}
/* empty */
#nw-app .empty{position:relative;margin-top:14px;padding:22px 20px 20px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;text-align:center;animation:nw-in .5s both}
#nw-app .empty .art{display:block;width:170px;height:auto;margin:0 auto 8px}
#nw-app .empty h2{margin:0;font-size:22px;font-weight:800;letter-spacing:-.015em}
#nw-app .empty p{margin:6px auto 0;max-width:300px;font-size:14px;line-height:1.42;color:var(--mu)}
#nw-app .empty .acts{display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap}
#root #nw-app .cta{height:46px;padding:0 20px;border-radius:23px;background:var(--btn);color:var(--btn-ink);font-weight:800;font-size:15px}
#root #nw-app .cta.alt{background:var(--sf2);color:var(--tx)}
/* skeleton + error */
#nw-app .sk{background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:nw-sh 1.3s linear infinite}
#nw-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#nw-app .err b{display:block;font-size:18px;font-weight:800}
#nw-app .err p{margin:6px 0 16px;color:var(--mu);font-size:14px}
#root #nw-app .err button{height:46px;padding:0 24px;border-radius:23px;background:var(--btn);color:var(--btn-ink);font-weight:800}
/* sheet */
#nw-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important}
#nw-app .layer.show{display:block}
#nw-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#nw-app .layer.open .scrim{opacity:1}
#nw-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:94%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--sf);box-shadow:0 -10px 40px rgba(10,14,30,.24);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);max-width:none!important}
#nw-app .layer.open .panel{transform:translateY(0)}
#nw-app .panel.drag{transition:none}
#nw-app .grab{display:grid;place-items:center;height:22px;flex:none;touch-action:none}
#nw-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#nw-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 18px max(16px,env(safe-area-inset-bottom))}
#nw-app .shd{display:flex;align-items:center;gap:10px;padding:2px 0 8px;touch-action:none}
#nw-app .shd b{flex:1;min-width:0;font-size:20px;font-weight:800;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .kind{display:flex;padding:3px;border-radius:15px;background:var(--sf2)}
#root #nw-app .kind button{flex:1;height:40px;border-radius:12px;font-weight:750;font-size:14.5px;color:var(--mu)}
#root #nw-app .kind button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(20,20,40,.14)}
#root #nw-app .kind button.on[data-k=asset]{color:var(--as)}
#root #nw-app .kind button.on[data-k=debt]{color:var(--li)}
#nw-app .lbl{display:block;margin:14px 2px 7px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#nw-app .types{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
#root #nw-app .tchip{height:62px;border-radius:16px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;font-size:11.5px;font-weight:700;color:var(--mu);white-space:nowrap;overflow:hidden;padding:0 2px}
#root #nw-app .tchip.on{background:var(--as);color:var(--chip-ink)}
#root #nw-app .tchip.on.debt{background:var(--li)}
#root #nw-app .fld{display:block;width:100%;height:50px;max-width:none!important;padding:0 14px;border-radius:15px;border:1.5px solid var(--hair);background:var(--bg);color:var(--tx);font:inherit;font-size:16px!important;font-weight:650;outline:0;-webkit-user-select:text;user-select:text}
#root #nw-app .fld:focus{border-color:var(--brass)}
#nw-app .amt{display:flex;align-items:baseline;justify-content:center;gap:4px;margin-top:4px;padding:8px 0 2px;border-bottom:2px solid var(--hair)}
#nw-app .amt:focus-within{border-color:var(--brass)}
#nw-app .amt em{font-style:normal;font-size:26px;font-weight:750;color:var(--mu)}
#root #nw-app .amt input{width:100%;max-width:none!important;min-height:0;padding:0;border:0;outline:0;background:none;color:var(--tx);font:inherit;font-size:44px!important;font-weight:830;letter-spacing:-.04em;line-height:1.1;text-align:left;font-variant-numeric:tabular-nums;-webkit-user-select:text;user-select:text;caret-color:var(--brass)}
#nw-app .qas{display:flex;gap:6px;margin-top:10px}
#root #nw-app .qa{flex:1;height:40px;border-radius:13px;background:var(--sf2);color:var(--tx);font-weight:750;font-size:13.5px}
#nw-app .prev{min-height:20px;margin-top:12px;text-align:center;font-size:13.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nw-app .prev b{color:var(--tx);font-weight:800}
#nw-app .prev .g{color:var(--as)}
#nw-app .prev .b{color:var(--li)}
#nw-app .serr{min-height:18px;margin-top:4px;font-size:13px;color:var(--li);text-align:center;font-weight:650}
#nw-app .sact{position:sticky;bottom:0;z-index:2;display:flex;gap:10px;margin-top:2px;padding:8px 0 4px;background:var(--sf)}
#root #nw-app .del{height:52px;padding:0 18px;border-radius:26px;color:var(--li);background:var(--li-soft);font-weight:750;font-size:15px;display:flex;align-items:center;gap:6px}
#root #nw-app .save{flex:1;height:52px;border-radius:26px;background:var(--btn);color:var(--btn-ink);font-weight:800;font-size:16.5px;transition:opacity .2s,transform .14s}
#root #nw-app .currow{display:flex;align-items:center;gap:12px;width:100%;height:52px;padding:0 4px;text-align:left;font-size:15.5px;font-weight:650}
#root #nw-app .currow+.currow{border-top:1px solid var(--hair)}
#nw-app .currow b{width:48px;font-weight:800}
#nw-app .currow span{flex:1;color:var(--mu)}
#nw-app .currow i{width:22px;height:22px;border-radius:11px;border:2px solid var(--hair)}
#nw-app .currow.on i{border:7px solid var(--brass)}
#nw-app .shint{margin:12px 2px 4px;font-size:12.5px;color:var(--mu);line-height:1.45}
#nw-app .sgrid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:6px}
#nw-app .sgrid div{padding:12px 10px;border-radius:16px;background:var(--sf2);min-width:0}
#nw-app .sgrid small{display:block;font-size:11.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#nw-app .sgrid b{display:block;margin-top:4px;font-size:16px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* toast + fx */
#root #nw-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:50px;border-radius:22px;background:var(--toast);color:#fff;border:var(--ink-b);font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.3);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #nw-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#nw-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:6px}
#root #nw-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#f2c46b;font-weight:750}
#nw-app .toast.noact{padding-right:16px}
#nw-app .toast.noact button{display:none}
#root #nw-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#nw-app.compact .scroll{padding:10px 12px 12px;overflow:hidden}
#root #nw-app.compact :is(.banner,.nudge,.card,.stats,.sec,.list,.note,.hfoot,.hd small,.curbtn,.dl small){display:none}
#nw-app.compact h1{font-size:20px}
#root #nw-app.compact .add{width:38px;height:38px}
#nw-app.compact .hd{padding:0}
#nw-app.compact .hero{margin-top:8px;padding:12px 14px 8px;border-radius:22px}
#nw-app.compact .big{font-size:36px}
#nw-app.compact .dl{margin-top:5px}
#nw-app.compact .chartbox,#nw-app.compact .chartbox svg{height:92px}
#nw-app .hero.nochart .hfoot{display:none}
#nw-app.compact .chartbox{margin-top:6px}
#nw-app.compact .empty{margin-top:10px;padding:14px}
#nw-app.compact .empty .art{width:110px}
#nw-app.compact .empty p{display:none}
@keyframes nw-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes nw-draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes nw-fade{from{opacity:0}to{opacity:1}}
@keyframes nw-grow{from{transform:scaleY(0)}to{transform:none}}
@keyframes nw-bar{from{transform:scaleX(0)}to{transform:none}}
@keyframes nw-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion: reduce){#nw-app *,#nw-app *::before{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const toastEl = app.querySelector('.toast')
  applyVars()
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); renderAll(false) })
  if (typeof offTheme === 'function') cleanups.push(offTheme)

  const compactNow = () => (root.clientHeight || innerHeight) < 430
  app.classList.toggle('compact', compactNow())

  // skeleton — painted before the first await
  scroller.innerHTML = `
    <div class="hd"><div class="t"><h1>Net Worth</h1><small>${esc(fmtMonL.format(new Date()))}</small></div></div>
    <div class="hero" style="height:${compactNow() ? 200 : 300}px"><div class="sk" style="width:46%;height:14px;border-radius:7px;opacity:.25"></div><div class="sk" style="width:70%;height:44px;border-radius:12px;margin-top:12px;opacity:.25"></div></div>
    <div class="sk" style="height:150px;border-radius:22px;margin-top:14px"></div>
    <div class="sk" style="height:220px;border-radius:22px;margin-top:14px"></div>`

  // ───────────────────────── state ─────────────────────────
  const accts = new Map() // id -> account
  let months = {} // 'YYYY-MM' -> { a, l, at, s?, del? }
  let range = ['6', '12', '36', 'all'].includes(ctx.state?.range) ? ctx.state.range : '12'
  let showAll = !!ctx.state?.all
  let displayed = null // hero number currently on screen (for the count-up)

  // ───────────────────────── rAF: tweens + confetti (one loop, idle when done) ─────────────────────────
  let raf = 0
  const tweens = new Map() // el -> { from, to, t0, dur }
  let parts = []
  let fx = null, fxc = null
  function kick() { if (!raf && !ctx.paused) raf = requestAnimationFrame(loop) }
  function loop(now) {
    raf = 0
    for (const [el, t] of tweens) {
      const p = clamp((now - t.t0) / t.dur, 0, 1)
      const e = 1 - Math.pow(1 - p, 3)
      el.textContent = money(t.from + (t.to - t.from) * e)
      if (p >= 1) { el.textContent = money(t.to); tweens.delete(el) }
    }
    if (parts.length && fxc) {
      const w = fx.width, h = fx.height
      fxc.clearRect(0, 0, w, h)
      parts = parts.filter((q) => q.life > 0)
      for (const q of parts) {
        q.vy += 0.32; q.vx *= 0.99; q.x += q.vx; q.y += q.vy; q.r += q.vr; q.life -= 1
        fxc.save(); fxc.globalAlpha = clamp(q.life / 40, 0, 1); fxc.translate(q.x, q.y); fxc.rotate(q.r)
        fxc.fillStyle = q.c; fxc.fillRect(-q.s / 2, -q.s / 4, q.s, q.s / 2); fxc.restore()
      }
      if (!parts.length) { fx.remove(); fx = fxc = null }
    }
    if ((tweens.size || parts.length) && !ctx.paused) raf = requestAnimationFrame(loop)
  }
  cleanups.push(() => cancelAnimationFrame(raf))
  const offPause = ctx.onPause?.(() => { cancelAnimationFrame(raf); raf = 0 })
  const offResume = ctx.onResume?.(() => kick())
  if (typeof offPause === 'function') cleanups.push(offPause)
  if (typeof offResume === 'function') cleanups.push(offResume)
  let tweenT = 0
  cleanups.push(() => clearTimeout(tweenT))
  function tweenTo(el, to) {
    const from = displayed
    displayed = to
    if (reduced || hide || from == null || Math.abs(from - to) < 1) { el.textContent = money(to); return }
    el.textContent = money(from)
    tweens.set(el, { from, to, t0: performance.now(), dur: 900 })
    kick()
    // headless / throttled frames: make sure the final value always lands (one timer, reused)
    clearTimeout(tweenT)
    tweenT = setTimeout(() => { if (tweens.has(el)) { tweens.delete(el); el.textContent = money(to) } }, 1100)
  }
  function burst(x, y) {
    if (reduced) return
    if (!fx) {
      fx = document.createElement('canvas'); fx.className = 'fx'
      const dpr = Math.min(2, devicePixelRatio || 1)
      fx.width = app.clientWidth * dpr; fx.height = app.clientHeight * dpr
      fxc = fx.getContext('2d'); fxc.scale(dpr, dpr)
      app.appendChild(fx)
    }
    const cols = ['#f2c46b', '#e8a93a', '#53d3a3', '#fff1c9', '#7fb2ff', '#ff8399']
    for (let i = 0; i < 90; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2, v = 5 + Math.random() * 7
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, s: 6 + Math.random() * 6, c: cols[i % cols.length], life: 70 + Math.random() * 40 })
    }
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

  // ───────────────────────── storage ─────────────────────────
  async function putAcct(a) {
    try { await ctx.store.put('acct:' + a.id, a); return true } catch { toast('Couldn’t save — check your connection'); return false }
  }
  async function delAcct(id) {
    try { await ctx.store.delete('acct:' + id) } catch { toast('Couldn’t delete — try again') }
  }
  function saveSettings() { ctx.store.put('settings', { cur }).catch(() => toast('Couldn’t save your settings')) }
  let snapChain = Promise.resolve()
  function persistSnaps() {
    snapChain = snapChain.then(async () => {
      try {
        const stored = await ctx.store.get('snapshots').catch(() => null)
        const theirs = stored?.months && typeof stored.months === 'object' ? stored.months : {}
        for (const m in theirs) { if (validMon(m) && (!months[m] || (theirs[m].at || 0) > (months[m].at || 0))) months[m] = theirs[m] }
        const keys = Object.keys(months).sort()
        while (keys.length > 120) delete months[keys.shift()]
        await ctx.store.put('snapshots', { v: 1, months })
      } catch { toast('Couldn’t save this month’s snapshot') }
    })
    return snapChain
  }

  // ───────────────────────── model ─────────────────────────
  const list = (kind) => [...accts.values()].filter((a) => a.kind === kind).sort((x, y) => y.bal - x.bal || String(x.name).localeCompare(String(y.name)))
  function totals() {
    let a = 0, l = 0
    for (const x of accts.values()) { if (x.kind === 'debt') l += x.bal; else a += x.bal }
    return { a, l, n: a - l }
  }
  const allSample = () => accts.size > 0 && [...accts.values()].every((x) => x.sample)
  const hasSample = () => [...accts.values()].some((x) => x.sample) || Object.values(months).some((m) => m.s && !m.del)
  function snaps() {
    return Object.keys(months).filter((m) => validMon(m) && !months[m].del).sort().map((m) => ({ m, a: +months[m].a || 0, l: +months[m].l || 0, n: (+months[m].a || 0) - (+months[m].l || 0), s: !!months[m].s }))
  }
  function logThisMonth() {
    const t = totals()
    const m = curMon()
    if (!accts.size) { if (months[m] && !months[m].del) months[m] = { del: true, at: Date.now() } }
    else months[m] = { a: Math.round(t.a), l: Math.round(t.l), at: Date.now(), ...(allSample() ? { s: true } : {}) }
    return persistSnaps()
  }
  const prevSnap = () => { const c = curMon(); return snaps().filter((s) => s.m < c).pop() || null }
  function yearAgo() {
    const target = addMon(curMon(), -12)
    const s = snaps().filter((x) => x.m < curMon())
    if (!s.length) return null
    return s.filter((x) => x.m <= target).pop() || s[0]
  }

  function examples() {
    const now = Date.now()
    const A = [['cash', 'Checking', 6840, 2], ['cash', 'High-yield savings', 18500, 9], ['invest', 'Brokerage', 42300, 4], ['retire', '401(k)', 88950, 11], ['property', 'Home', 415000, 40], ['vehicle', 'Car', 17200, 60]]
    const D = [['mortgage', 'Mortgage', 312400, 8], ['loan', 'Car loan', 9850, 8], ['card', 'Credit card', 1640, 3], ['student', 'Student loan', 14200, 20]]
    const out = []
    for (const [type, name, bal, d] of A) out.push({ id: 'ex-' + uid(), kind: 'asset', type, name, bal, at: now - d * 864e5, sample: true })
    for (const [type, name, bal, d] of D) out.push({ id: 'ex-' + uid(), kind: 'debt', type, name, bal, at: now - d * 864e5, sample: true })
    const a0 = A.reduce((s, x) => s + x[2], 0), l0 = D.reduce((s, x) => s + x[2], 0)
    const ms = {}
    const c = curMon()
    for (let i = 17; i >= 1; i--) {
      // a believable story: steady saving, mortgage amortising, a market dip ~7 months back
      const dip = i >= 5 && i <= 8 ? [0, 0, 0, 0, 0, -6200, -11800, -9100, -3400][i] : 0
      const a = a0 - i * 3150 + Math.sin(i * 1.7) * 1900 + dip
      const l = l0 + i * 1040 + Math.cos(i * 2.3) * 420
      ms[addMon(c, -i)] = { a: Math.round(a), l: Math.round(l), at: now - i * 30 * 864e5, s: true }
    }
    ms[c] = { a: a0, l: l0, at: now, s: true }
    return { accounts: out, months: ms }
  }
  async function addExamples() {
    const ex = examples()
    for (const a of ex.accounts) accts.set(a.id, a)
    for (const m in ex.months) if (!months[m] || months[m].del || months[m].s) months[m] = ex.months[m]
    await Promise.all(ex.accounts.map((a) => ctx.store.put('acct:' + a.id, a)))
    await persistSnaps()
  }

  async function load() {
    const rows = await ctx.store.list()
    let meta = null
    for (const r of rows || []) {
      const k = String(r?.key || ''), v = r?.value
      if (k.startsWith('acct:') && v && typeof v === 'object' && (v.kind === 'asset' || v.kind === 'debt')) {
        accts.set(v.id || k.slice(5), { ...v, id: v.id || k.slice(5), bal: Math.max(0, +v.bal || 0), name: String(v.name || 'Account').slice(0, 40) })
      } else if (k === 'snapshots' && v?.months && typeof v.months === 'object') {
        for (const m in v.months) if (validMon(m) && v.months[m] && typeof v.months[m] === 'object') months[m] = v.months[m]
      } else if (k === 'settings' && v) setCur(v.cur)
      else if (k === 'meta') meta = v
    }
    if (!meta?.seeded) {
      let ok = true
      if (!accts.size && !Object.keys(months).length) { try { await addExamples() } catch { ok = false } }
      if (ok) ctx.store.put('meta', { seeded: true }).catch(() => {})
    }
  }

  // ───────────────────────── chart ─────────────────────────
  function smooth(pts) {
    if (pts.length < 2) return pts.length ? `M${pts[0][0]},${pts[0][1]}` : ''
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2
      const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6
      const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6
      d += `C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`
    }
    return d
  }
  let geo = null // last chart geometry for scrubbing
  let fullLen = 0 // points in the unfiltered series (range chips are pointless below 2)
  function chartData() {
    const c = curMon()
    let s = snaps().filter((x) => x.m <= c && x.m !== c)
    const t = totals()
    if (accts.size) s.push({ m: c, a: t.a, l: t.l, n: t.n, prov: !months[c] || !!months[c].del })
    else if (months[c] && !months[c].del) s.push(snaps().find((x) => x.m === c))
    // month-over-month change, computed on the full series so the first visible bar has one too
    s.forEach((p, i) => { p.d = i ? p.n - s[i - 1].n : null })
    fullLen = s.length
    if (range !== 'all') { const from = addMon(c, -(+range - 1)); s = s.filter((x) => x.m >= from) }
    return s
  }
  // The ink card: net worth on its OWN scale (brass line + glow area) so the trend reads even
  // when a house and a mortgage dwarf it, and a strip of month-over-month change bars below.
  function drawChart(box, animate) {
    const pts = chartData()
    box.style.height = ''
    box.parentElement?.classList.toggle('nochart', fullLen < 2)
    const w = Math.max(240, box.clientWidth || 330), h = box.clientHeight || 172
    if (pts.length < 2) {
      geo = null
      box.style.height = app.classList.contains('compact') ? '' : '96px'
      box.innerHTML = `<div class="msg">${pts.length ? 'Your chart starts here. Each month you update a balance adds a point.' : 'Add an account to start your chart.'}</div>`
      return
    }
    const compact = app.classList.contains('compact')
    const padL = 4, padR = 50, padT = 10, padB = 20
    const band = compact ? 0 : 30, gap = compact ? 0 : 10
    const netBot = h - padB - band - gap
    const first = pts[0].m, N = monDiff(first, pts[pts.length - 1].m) + 1
    let lo = Math.min(...pts.map((p) => p.n)), hi = Math.max(...pts.map((p) => p.n))
    const span = hi - lo || Math.max(1, Math.abs(hi) * 0.1)
    lo -= span * 0.18; hi += span * 0.12
    const y = (v) => padT + ((hi - v) / (hi - lo)) * (netBot - padT)
    const slot = (w - padL - padR) / N
    const cx = (m) => padL + slot * (monDiff(first, m) + 0.5)
    const lp = pts.map((p) => [cx(p.m), y(p.n)])
    const path = smooth(lp)
    const last = lp[lp.length - 1], prov = pts[pts.length - 1].prov
    const area = `${path}L${last[0].toFixed(1)},${netBot}L${lp[0][0].toFixed(1)},${netBot}Z`
    // change strip
    let bars = ''
    if (band) {
      const mid = netBot + gap + band / 2
      const md = Math.max(1, ...pts.map((p) => Math.abs(p.d || 0)))
      const bw = clamp(slot * 0.5, 2, 14), rr = Math.min(3, bw / 2)
      bars += `<line x1="${padL}" x2="${w - padR + 6}" y1="${mid}" y2="${mid}" stroke="rgba(255,255,255,.14)" stroke-width="1"/>`
      pts.forEach((p, i) => {
        if (p.d == null) return
        const hh = Math.max(1.5, (Math.abs(p.d) / md) * (band / 2 - 1))
        const up = p.d >= 0
        bars += `<rect class="${up ? 'up' : 'dn'}" style="animation-delay:${Math.min(i * 24, 520)}ms" x="${(cx(p.m) - bw / 2).toFixed(1)}" y="${(up ? mid - hh : mid).toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" rx="${rr}" fill="${up ? '#53d3a3' : '#ff8399'}" opacity="${p.prov ? 0.45 : 0.9}"/>`
      })
      bars += `<text x="${w - padR + 10}" y="${mid + 3.5}" fill="rgba(255,255,255,.42)" font-size="10" font-weight="700">Δ/mo</text>`
    }
    const step = Math.max(1, Math.ceil(N / 6))
    let xl = ''
    for (let i = N - 1; i >= 0; i -= step) {
      const m = addMon(first, i), d = parseMon(m)
      const label = d.getMonth() === 0 || (i === 0 && N > 13) ? String(d.getFullYear()) : fmtMonS.format(d)
      xl += `<text x="${(padL + slot * (i + 0.5)).toFixed(1)}" y="${h - 4}" text-anchor="middle">${label}</text>`
    }
    const vmax = Math.max(...pts.map((p) => p.n)), vmin = Math.min(...pts.map((p) => p.n))
    const yl = [[vmax, y(vmax)], [vmin, y(vmin)]]
    const zero = lo < 0 && hi > 0 ? y(0) : null
    box.innerHTML = `<svg viewBox="0 0 ${w} ${h}" class="${animate && !reduced ? 'anim' : ''}" aria-label="Monthly net worth chart">
      <defs><linearGradient id="nw-ar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f2c46b" stop-opacity=".34"/><stop offset="1" stop-color="#f2c46b" stop-opacity="0"/></linearGradient></defs>
      <g stroke="rgba(255,255,255,.1)" stroke-width="1" stroke-dasharray="2 5">${yl.map(([, yy]) => `<line x1="${padL}" x2="${w - padR + 6}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}"/>`).join('')}</g>
      ${zero != null ? `<line x1="${padL}" x2="${w - padR + 6}" y1="${zero.toFixed(1)}" y2="${zero.toFixed(1)}" stroke="rgba(255,131,153,.5)" stroke-width="1"/>` : ''}
      <g fill="rgba(255,255,255,.55)" font-size="10.5" font-weight="650">${yl.map(([v, yy], i) => `<text x="${w - padR + 10}" y="${(yy + (i ? 8 : 0)).toFixed(1)}">${moneyC(v)}</text>`).join('')}</g>
      <path class="narea" d="${area}" fill="url(#nw-ar)"/>
      <g class="bars">${bars}</g>
      <path d="${path}" fill="none" stroke="rgba(242,196,107,.22)" stroke-width="8" stroke-linecap="round"/>
      <path class="nline" pathLength="1" d="${path}" fill="none" stroke="#f2c46b" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
      <g class="ndot"><circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="10" fill="rgba(242,196,107,.2)"/><circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4.8" fill="${prov ? '#14203d' : '#f2c46b'}" stroke="${prov ? '#f2c46b' : '#14203d'}" stroke-width="2"/></g>
      <g fill="rgba(255,255,255,.5)" font-size="10.5" font-weight="650">${xl}</g>
      <g class="hl" style="display:none"><line y1="${padT - 4}" y2="${h - padB}" stroke="rgba(255,255,255,.55)" stroke-width="1"/><circle r="5" fill="#fff" stroke="#f2c46b" stroke-width="2.5"/></g>
    </svg><div class="tip"></div>`
    geo = { pts, cx, y, w, padL, padR }
  }
  function scrubAt(box, clientX) {
    if (!geo) return
    const r = box.getBoundingClientRect()
    const x = clientX - r.left
    let best = geo.pts[0], bd = Infinity
    for (const p of geo.pts) { const d = Math.abs(geo.cx(p.m) - x); if (d < bd) { bd = d; best = p } }
    const hl = box.querySelector('.hl'), tip = box.querySelector('.tip')
    if (!hl || !tip) return
    const px = geo.cx(best.m), py = geo.y(best.n)
    hl.style.display = ''
    hl.querySelector('line').setAttribute('x1', px); hl.querySelector('line').setAttribute('x2', px)
    hl.querySelector('circle').setAttribute('cx', px); hl.querySelector('circle').setAttribute('cy', py)
    tip.innerHTML = `<small>${esc(fmtMonSY.format(parseMon(best.m)))}${best.prov ? ' · not logged' : ''}</small><b>${money(best.n)}</b><small>${best.d == null ? '' : `<span style="color:${best.d >= 0 ? '#13845f' : '#c93a55'}">${signed(best.d)}</span> · `}<u>${moneyC(best.a)}</u> own · <s>${moneyC(best.l)}</s> owe</small>`
    tip.classList.add('on')
    const tw = tip.offsetWidth || 150
    tip.style.left = clamp(px - tw / 2, 0, r.width - tw) + 'px'
    tip.style.top = (py < 70 ? Math.min(py + 14, r.height - 60) : -8) + 'px'
  }
  function endScrub(box) {
    const hl = box.querySelector('.hl'), tip = box.querySelector('.tip')
    if (hl) hl.style.display = 'none'
    if (tip) tip.classList.remove('on')
  }

  // ───────────────────────── render ─────────────────────────
  const assetShades = () => {
    const base = dark ? '#53d3a3' : '#13845f'
    return [base, mix(base, '#f2c46b', 0.45), mix(base, '#6aa8ff', 0.5), mix(base, dark ? '#ffffff' : '#0b2a20', 0.45), mix(base, '#c7b6ff', 0.6), mix(base, '#ffd27a', 0.75), mix(base, '#9aa3ad', 0.7)]
  }
  function emptyArt() {
    return `<svg class="art" viewBox="0 0 170 104" aria-hidden="true">
      <rect x="8" y="6" width="154" height="92" rx="18" fill="#14203d"/>
      <rect x="8" y="6" width="154" height="92" rx="18" fill="url(#nwg)" opacity=".6"/>
      <defs><radialGradient id="nwg" cx=".85" cy="0" r=".9"><stop offset="0" stop-color="#f2c46b" stop-opacity=".5"/><stop offset="1" stop-color="#f2c46b" stop-opacity="0"/></radialGradient></defs>
      ${[18, 24, 22, 30, 34, 31, 40, 46].map((v, i) => `<rect x="${26 + i * 15}" y="${62 - v}" width="8" height="${v}" rx="3" fill="#53d3a3" opacity=".85"/><rect x="${26 + i * 15}" y="64" width="8" height="${Math.max(4, 22 - i * 2.4)}" rx="3" fill="#ff8399" opacity=".8"/>`).join('')}
      <path d="M30 52C45 48 52 44 60 42S78 38 90 33 112 26 128 20 140 16 147 14" fill="none" stroke="#f2c46b" stroke-width="3" stroke-linecap="round"/>
      <circle cx="147" cy="14" r="4.5" fill="#f2c46b"/>
    </svg>`
  }

  function renderAll(animate = true) {
    app.classList.toggle('compact', compactNow())
    const t = totals()
    const m = curMon()
    const prev = prevSnap()
    const ya = yearAgo()
    const sample = hasSample()
    const head = `<div class="hd"><div class="t"><h1>Net Worth</h1><small>${esc(fmtMonL.format(new Date()))}${accts.size ? ` · ${accts.size} account${accts.size === 1 ? '' : 's'}` : ''}</small></div>
      <button class="curbtn" data-act="cur" aria-label="Currency">${cur}</button>
      <button class="add" data-act="new" aria-label="Add an account">${ic(I.plus)}</button></div>`
    if (!accts.size && !snaps().length) {
      displayed = null
      scroller.innerHTML = `${head}
        <div class="empty">${emptyArt()}<h2>What are you worth?</h2>
          <p>List what you own and what you owe. Each month you update your balances, a snapshot lands on your chart.</p>
          <div class="acts"><button class="cta" data-act="new">Add an account</button><button class="cta alt" data-act="example">Try an example</button></div></div>
        <p class="note">Private to you. No bank login — you type every number.</p>`
      return
    }
    const ch = prev ? t.n - prev.n : null
    const chPct = prev && Math.abs(prev.n) > 0 ? ch / Math.abs(prev.n) : null
    const yc = ya ? t.n - ya.n : null
    const ratio = t.a > 0 ? t.l / t.a : t.l > 0 ? 1 : 0
    const cash = list('asset').filter((a) => a.type === 'cash').reduce((s, a) => s + a.bal, 0)
    const aList = list('asset'), dList = list('debt')
    // asset mix by type
    const byType = new Map()
    for (const a of aList) byType.set(a.type, (byType.get(a.type) || 0) + a.bal)
    const mixArr = [...byType].sort((x, y) => y[1] - x[1])
    const shades = assetShades()
    const sl = snaps().filter((x) => x.m <= m).reverse()
    const slShown = showAll ? sl : sl.slice(0, 6)
    const maxN = Math.max(1, ...sl.map((x) => Math.abs(x.n)))
    const needLog = accts.size && (!months[m] || months[m].del) && sl.length > 0
    const acctRow = (a, tot) => {
      const tp = typeOf(a.kind, a.type)
      const share = tot > 0 ? a.bal / tot : 0
      const paid = a.kind === 'debt' && a.bal === 0
      return `<button class="acct ${a.kind}" data-edit="${esc(a.id)}">
        <span class="ti">${ic(I[tp[2]])}</span>
        <span class="mid"><span class="nm"><span>${esc(a.name)}</span>${a.sample && !allSample() ? '<i class="ex">EXAMPLE</i>' : ''}</span>
          <span class="sh"><i style="width:${(share * 100).toFixed(1)}%"></i></span>
          <span class="cap">${esc(tp[1])} · ${esc(ago(a.at))}</span></span>
        <span class="bv"><b class="${paid ? 'paid' : ''}">${paid ? 'Paid off' : (a.kind === 'debt' ? '−' : '') + money(a.bal)}</b><small>${paid ? '' : share > 0 && share < 0.005 ? '<1%' : pct0.format(share)}</small></span></button>`
    }
    scroller.innerHTML = `${head}
      <div class="hero">
        <div class="htop"><span class="k">Net worth${sample && allSample() ? '<i>EXAMPLE</i>' : ''}</span>
          <button class="iconbtn" data-act="hide" aria-label="${hide ? 'Show amounts' : 'Hide amounts'}">${ic(hide ? I.eyeOff : I.eye)}</button></div>
        <b class="big ${t.n < 0 ? 'neg' : ''}"></b>
        <div class="dl">${ch == null ? '<span class="chg">First month</span>' : `<span class="chg ${ch > 0.5 ? 'g' : ch < -0.5 ? 'b' : ''}">${ic(ch >= 0 ? I.up : I.down)}${signed(ch)}${chPct != null && !hide ? ` · ${pct.format(Math.abs(chPct))}` : ''}</span><small>since ${esc(fmtMonOnly.format(parseMon(prev.m)))}</small>`}</div>
        <div class="chartbox"></div>
        <div class="hfoot"><div class="legend"><span><i class="n"></i>Net worth</span></div>
          <div class="seg">${[['6', '6M'], ['12', '1Y'], ['36', '3Y'], ['all', 'All']].map(([k, l]) => `<button data-range="${k}" class="${range === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      </div>
      ${sample ? `<div class="banner"><span>These are example numbers. Clear them and add your own accounts.</span><button class="ghost" data-act="clear-ex">Clear</button></div>` : ''}
      ${needLog ? `<div class="nudge"><span class="ico">${ic(I.camera)}</span><span class="tx"><b>Log ${esc(fmtMonOnly.format(new Date()))}</b><small>Balances unchanged? Save them as this month.</small></span><button class="pill" data-act="log">Log</button></div>` : ''}
      <div class="card"><h3>Own vs. owe</h3>
        <div class="owe"><div><small><i></i>Assets</small><b>${money(t.a)}</b></div><div class="r"><small>Debts<i></i></small><b>${money(t.l)}</b></div></div>
        <div class="split">${t.a > 0 ? `<i class="a" style="flex-grow:${t.a}"></i>` : ''}${t.l > 0 ? `<i class="l" style="flex-grow:${t.l}"></i>` : ''}</div>
        ${mixArr.length ? `<div class="mix">${mixArr.map(([k, v], i) => `<i style="flex:${v} 1 0;background:${shades[i % shades.length]}"></i>`).join('')}</div>
        <div class="mixl">${mixArr.slice(0, 6).map(([k, v], i) => `<span><i style="background:${shades[i % shades.length]}"></i><em>${esc(typeOf('asset', k)[1])}</em><b>${pct0.format(t.a ? v / t.a : 0)}</b></span>`).join('')}</div>` : ''}
      </div>
      <div class="stats">
        <div class="st" style="animation-delay:40ms"><span class="k">This month</span><span class="v ${ch == null ? '' : ch >= 0 ? 'g' : 'b'}">${ch == null ? '—' : signed(ch)}</span><span class="s">${prev ? `vs ${esc(fmtMonSY.format(parseMon(prev.m)))}` : 'No earlier snapshot'}</span></div>
        <div class="st" style="animation-delay:80ms"><span class="k">${ya && monDiff(ya.m, m) >= 12 ? 'Past year' : 'Since start'}</span><span class="v ${yc == null ? '' : yc >= 0 ? 'g' : 'b'}">${yc == null ? '—' : signed(yc)}</span><span class="s">${ya ? `${Math.abs(ya.n) > 0 && !hide ? `${yc >= 0 ? '+' : '−'}${pct0.format(Math.abs(yc / ya.n))} ` : ''}since ${esc(fmtMonS.format(parseMon(ya.m)))} ’${String(parseMon(ya.m).getFullYear()).slice(2)}` : 'Log a few months'}</span></div>
        <div class="st" style="animation-delay:120ms"><span class="k">Debt ratio</span><span class="v">${pct0.format(ratio)}</span><span class="bar"><i style="width:${clamp(ratio * 100, 0, 100).toFixed(1)}%"></i></span><span class="s">${ratio < 0.3 ? 'Comfortable' : ratio < 0.6 ? 'Moderate' : ratio < 1 ? 'Heavily leveraged' : 'Debts exceed assets'}</span></div>
        <div class="st" style="animation-delay:160ms"><span class="k">Cash on hand</span><span class="v">${money(cash)}</span><span class="s">${t.a > 0 ? `${pct0.format(cash / t.a)} of assets` : 'No cash accounts'}</span></div>
      </div>
      <div class="sec"><h3>Assets</h3><small class="a">${money(t.a)}</small></div>
      <div class="list">${aList.map((a) => acctRow(a, t.a)).join('')}<button class="addrow" data-act="new" data-kind="asset">${ic(I.plus)}Add an asset</button></div>
      <div class="sec"><h3>Debts</h3><small class="l">${t.l ? '−' + money(t.l) : money(0)}</small></div>
      <div class="list">${dList.map((a) => acctRow(a, t.l)).join('')}<button class="addrow" data-act="new" data-kind="debt">${ic(I.plus)}Add a debt</button></div>
      ${sl.length ? `<div class="sec"><h3>Monthly snapshots</h3><small>${sl.length}</small></div>
      <div class="list">${slShown.map((s, i) => {
        const p = sl[i + 1 + (showAll ? 0 : 0)] || null
        const d = p ? s.n - p.n : null
        return `<button class="snaprow" data-snap="${s.m}"><span class="mo"><b>${esc(fmtMonS.format(parseMon(s.m)))}</b><small>${parseMon(s.m).getFullYear()}</small></span>
          <span class="sb"><i style="width:${clamp((Math.max(0, s.n) / maxN) * 100, 2, 100).toFixed(1)}%"></i></span>
          <span class="sv"><b>${money(s.n)}</b><small class="${d == null ? '' : d >= 0 ? 'g' : 'b'}">${d == null ? 'first' : signed(d)}</small></span></button>`
      }).join('')}${sl.length > 6 ? `<button class="more ${showAll ? 'up' : ''}" data-act="all">${showAll ? 'Show less' : `Show all ${sl.length}`}${ic(I.chev)}</button>` : ''}</div>` : ''}
      <p class="note">One snapshot per month is saved automatically when you change a balance. Your balances are private to your account and sync across your devices. No bank login needed.</p>`
    const big = scroller.querySelector('.big')
    tweenTo(big, t.n)
    drawChart(scroller.querySelector('.chartbox'), animate)
    if (!animate) scroller.querySelectorAll('.hero,.card,.st,.list,.acct,.banner,.nudge').forEach((n) => { n.style.animation = 'none' })
  }

  // ───────────────────────── events ─────────────────────────
  scroller.addEventListener('click', async (e) => {
    const b = e.target.closest('button')
    if (!b) return
    if (b.dataset.range) { range = b.dataset.range; ctx.setState?.({ range }); scroller.querySelectorAll('[data-range]').forEach((x) => x.classList.toggle('on', x === b)); drawChart(scroller.querySelector('.chartbox'), true); return }
    if (b.dataset.edit) { const a = accts.get(b.dataset.edit); if (a) openSheet('acct', a); return }
    if (b.dataset.snap) { openSheet('snap', b.dataset.snap); return }
    const act = b.dataset.act
    if (act === 'new') openSheet('acct', null, b.dataset.kind || 'asset')
    else if (act === 'cur') openSheet('cur')
    else if (act === 'hide') { hide = !hide; ctx.setState?.({ hide }); displayed = totals().n; renderAll(false) }
    else if (act === 'all') { showAll = !showAll; ctx.setState?.({ all: showAll }); renderAll(false) }
    else if (act === 'log') {
      await logThisMonth(); renderAll(false); toast(`${fmtMonOnly.format(new Date())} logged`)
    } else if (act === 'example') {
      try { await addExamples(); displayed = 0; renderAll(true); toast('Example balance sheet added') } catch { toast('Couldn’t add the example — try again') }
    } else if (act === 'clear-ex') {
      const gone = [...accts.values()].filter((a) => a.sample)
      const goneM = Object.keys(months).filter((m) => months[m].s && !months[m].del).map((m) => [m, months[m]])
      gone.forEach((a) => accts.delete(a.id))
      const now = Date.now()
      goneM.forEach(([m]) => { months[m] = { del: true, at: now } })
      displayed = null
      renderAll(true)
      await Promise.all(gone.map((a) => delAcct(a.id)))
      if (accts.size) await logThisMonth(); else await persistSnaps()
      toast(`Cleared ${gone.length} example account${gone.length === 1 ? '' : 's'}`, async () => {
        const t2 = Date.now()
        gone.forEach((a) => accts.set(a.id, a))
        goneM.forEach(([m, v]) => { months[m] = { ...v, at: t2 } })
        renderAll(false)
        await Promise.all(gone.map((a) => putAcct(a)))
        await persistSnaps()
      })
    }
  })
  // chart scrub
  let scrubbing = false
  scroller.addEventListener('pointerdown', (e) => { const box = e.target.closest('.chartbox'); if (!box || !geo) return; scrubbing = true; scrubAt(box, e.clientX) })
  scroller.addEventListener('pointermove', (e) => { if (!scrubbing) return; const box = scroller.querySelector('.chartbox'); if (box) scrubAt(box, e.clientX) })
  const stopScrub = () => { if (!scrubbing) return; scrubbing = false; const box = scroller.querySelector('.chartbox'); if (box) endScrub(box) }
  scroller.addEventListener('pointerup', stopScrub)
  scroller.addEventListener('pointercancel', stopScrub)
  scroller.addEventListener('pointerleave', stopScrub)
  // resize → redraw chart + compact switch
  let rzT = 0, lastW = root.clientWidth, lastH = root.clientHeight
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (root.clientWidth === lastW && root.clientHeight === lastH) return
    lastW = root.clientWidth; lastH = root.clientHeight
    clearTimeout(rzT); rzT = setTimeout(() => { if (scroller.querySelector('.chartbox') || scroller.querySelector('.empty')) renderAll(false) }, 120)
  }) : null
  ro?.observe(root)
  cleanups.push(() => { ro?.disconnect(); clearTimeout(rzT) })

  // ───────────────────────── sheet ─────────────────────────
  let sheet = null
  const parseAmt = (s) => { const v = Number(String(s || '').replace(/[^0-9.]/g, '')); return isFinite(v) ? v : NaN }
  function openSheet(mode, arg, kind) {
    clearTimeout(toastT); toastEl.classList.remove('on'); undoFn = null
    if (mode === 'acct') {
      const a = arg
      sheet = { mode, id: a?.id || null, kind: a?.kind || kind || 'asset', type: a?.type || null, orig: a || null }
      if (!sheet.type) sheet.type = TYPES[sheet.kind][0][0]
      sbody.innerHTML = `<div class="shd"><b>${a ? esc(a.name) : 'New account'}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
        ${a ? '' : `<div class="kind"><button data-k="asset">I own it</button><button data-k="debt">I owe it</button></div>`}
        <label class="lbl">Type</label><div class="types"></div>
        <label class="lbl" for="nw-name">Name</label><input id="nw-name" class="fld" maxlength="40" autocomplete="off" value="${esc(a?.name || '')}">
        <label class="lbl" for="nw-amt">${a ? 'Current balance' : 'Balance'}</label>
        <div class="amt"><em>${esc(fmtFull.formatToParts(0).find((p) => p.type === 'currency')?.value || '$')}</em><input id="nw-amt" inputmode="decimal" autocomplete="off" placeholder="0" value="${a ? nf0.format(a.bal) : ''}"></div>
        <div class="qas">${[-1000, -100, 100, 1000].map((v) => `<button class="qa" data-q="${v}">${v < 0 ? '−' : '+'}${nf0.format(Math.abs(v))}</button>`).join('')}</div>
        <div class="prev"></div><div class="serr"></div>
        <div class="sact">${a ? `<button class="del" data-s="del">${ic(I.trash)}Delete</button>` : ''}<button class="save" data-s="save">${a ? 'Update balance' : 'Add account'}</button></div>`
      paintKind()
      const amt = sbody.querySelector('#nw-amt')
      amt.addEventListener('input', preview)
      amt.addEventListener('blur', () => { const v = parseAmt(amt.value); if (amt.value.trim() && isFinite(v)) amt.value = nf0.format(Math.round(v)) })
      preview()
    } else if (mode === 'cur') {
      sheet = { mode }
      sbody.innerHTML = `<div class="shd"><b>Currency</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
        ${CURS.map(([c, n]) => `<button class="currow ${c === cur ? 'on' : ''}" data-c="${c}"><b>${c}</b><span>${esc(n)}</span><i></i></button>`).join('')}
        <p class="shint">Changes how amounts are shown. Balances aren’t converted — keep every account in the same currency.</p>`
    } else if (mode === 'snap') {
      const s = snaps().find((x) => x.m === arg)
      if (!s) return
      sheet = { mode, m: arg }
      const isCur = arg === curMon()
      sbody.innerHTML = `<div class="shd"><b>${esc(fmtMonL.format(parseMon(arg)))}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
        <div class="sgrid"><div><small>Own</small><b style="color:var(--as)">${moneyC(s.a)}</b></div><div><small>Owe</small><b style="color:var(--li)">${moneyC(s.l)}</b></div><div><small>Net</small><b>${moneyC(s.n)}</b></div></div>
        <p class="shint">${isCur ? 'This month’s snapshot follows your balances as you update them.' : `Saved ${s.s ? 'as an example' : 'from your balances that month'}. Delete it if it was a mistake — your accounts are not affected.`}</p>
        <div class="sact"><button class="del" data-s="delsnap" style="flex:1;justify-content:center">${ic(I.trash)}Delete snapshot</button></div>`
    }
    layer.classList.add('show')
    panel.style.transform = ''
    void panel.offsetHeight // flush the display change so the slide-up transition runs
    layer.classList.add('open')
  }
  function paintKind() {
    sbody.querySelectorAll('.kind button').forEach((b) => b.classList.toggle('on', b.dataset.k === sheet.kind))
    sbody.querySelector('.types').innerHTML = TYPES[sheet.kind].map(([k, l, icon]) => `<button class="tchip ${sheet.kind} ${k === sheet.type ? 'on' : ''}" data-t="${k}">${ic(I[icon])}${esc(l.replace('Investments', 'Invest').replace('Retirement', 'Retire').replace('Student loan', 'Student').replace('Credit card', 'Card'))}</button>`).join('')
    const nm = sbody.querySelector('#nw-name')
    if (nm) nm.placeholder = `e.g. ${typeOf(sheet.kind, sheet.type)[3]}`
    preview()
  }
  function preview() {
    const el = sbody.querySelector('.prev')
    if (!el || sheet?.mode !== 'acct') return
    const v = parseAmt(sbody.querySelector('#nw-amt')?.value)
    const t = totals()
    const old = sheet.orig ? (sheet.orig.kind === 'debt' ? -sheet.orig.bal : sheet.orig.bal) : 0
    const nv = isFinite(v) ? (sheet.kind === 'debt' ? -v : v) : old
    const n = t.n - old + nv, d = n - t.n
    el.innerHTML = Math.abs(d) < 0.5 ? `Net worth stays <b>${money(t.n)}</b>` : `Net worth → <b>${money(n)}</b> <span class="${d > 0 ? 'g' : 'b'}">(${signed(d)})</span>`
  }
  function closeSheet() {
    layer.classList.remove('open')
    const s = sheet
    sheet = null
    setTimeout(() => { if (!sheet) { layer.classList.remove('show'); if (s) sbody.innerHTML = '' } }, 340)
  }
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  sbody.addEventListener('click', async (e) => {
    const b = e.target.closest('button')
    if (!b || !sheet) return
    if (b.dataset.s === 'close') return closeSheet()
    if (b.dataset.k) { sheet.kind = b.dataset.k; sheet.type = TYPES[sheet.kind][0][0]; return paintKind() }
    if (b.dataset.t) { sheet.type = b.dataset.t; return paintKind() }
    if (b.dataset.q) {
      const inp = sbody.querySelector('#nw-amt')
      const v = parseAmt(inp.value)
      inp.value = nf0.format(Math.max(0, Math.round((isFinite(v) ? v : 0) + Number(b.dataset.q))))
      b.animate?.([{ transform: 'scale(.92)' }, { transform: 'scale(1)' }], { duration: 180 })
      return preview()
    }
    if (b.dataset.c) {
      setCur(b.dataset.c); saveSettings(); closeSheet(); renderAll(false); toast(`Showing amounts in ${cur}`); return
    }
    if (b.dataset.s === 'delsnap') {
      const m = sheet.m, old = months[m]
      months[m] = { del: true, at: Date.now() }
      closeSheet(); renderAll(false)
      await persistSnaps()
      toast(`Deleted the ${fmtMonSY.format(parseMon(m))} snapshot`, async () => { months[m] = { ...old, at: Date.now() }; renderAll(false); await persistSnaps() })
      return
    }
    if (b.dataset.s === 'del') {
      const old = accts.get(sheet.id)
      if (!old) return closeSheet()
      accts.delete(old.id)
      closeSheet(); renderAll(false)
      await delAcct(old.id)
      await logThisMonth()
      toast(`Deleted ${old.name}`, async () => { accts.set(old.id, old); renderAll(false); await putAcct(old); await logThisMonth() })
      return
    }
    if (b.dataset.s === 'save') {
      const err = sbody.querySelector('.serr')
      const raw = sbody.querySelector('#nw-amt').value
      const v = parseAmt(raw)
      if (!raw.trim() || !isFinite(v)) { err.textContent = 'Enter a balance — 0 is fine for a paid-off debt'; return }
      if (v > 1e11) { err.textContent = 'That number is too large'; return }
      const name = (sbody.querySelector('#nw-name').value || '').trim().slice(0, 40) || typeOf(sheet.kind, sheet.type)[1]
      const before = totals().n
      const prior = sheet.orig
      const a = { id: sheet.id || uid(), kind: sheet.kind, type: sheet.type, name, bal: Math.round(v * 100) / 100, at: Date.now() }
      accts.set(a.id, a)
      const after = totals().n
      closeSheet()
      renderAll(false)
      const ok = await putAcct(a)
      if (!ok) { if (prior) accts.set(prior.id, prior); else accts.delete(a.id); renderAll(false); return }
      await logThisMonth()
      const hero = scroller.querySelector('.hero')
      const r = hero?.getBoundingClientRect(), ar = app.getBoundingClientRect()
      const bx = r ? r.left - ar.left + r.width / 2 : app.clientWidth / 2, by = r ? r.top - ar.top + 60 : 120
      const crossed = MILESTONES.filter((m) => before < m && after >= m).pop()
      if (prior && prior.kind === 'debt' && prior.bal > 0 && a.bal === 0) { burst(bx, by); toast(`${name} paid off`) }
      else if (crossed != null && !allSample()) { burst(bx, by); toast(crossed === 0 ? 'Net worth is positive' : `Milestone: ${fmtCmp.format(crossed)} net worth`) }
      else toast(prior ? `${name} updated` : `${name} added`)
    }
  })
  // swipe down to dismiss — from the grab bar or the sheet header
  let drag = null
  const dragStart = (e) => { if (!e.target.closest('.grab,.shd') || e.target.closest('button')) return; drag = { y: e.clientY, dy: 0, id: e.pointerId }; panel.classList.add('drag'); try { panel.setPointerCapture(e.pointerId) } catch {} }
  const dragMove = (e) => { if (!drag || e.pointerId !== drag.id) return; drag.dy = Math.max(0, e.clientY - drag.y); panel.style.transform = `translateY(${drag.dy}px)` }
  const dragEnd = () => { if (!drag) return; const dy = drag.dy; drag = null; panel.classList.remove('drag'); panel.style.transform = ''; if (dy > 90) closeSheet() }
  panel.addEventListener('pointerdown', dragStart)
  panel.addEventListener('pointermove', dragMove)
  panel.addEventListener('pointerup', dragEnd)
  panel.addEventListener('pointercancel', dragEnd)

  // ───────────────────────── boot ─────────────────────────
  async function boot() {
    try {
      await load()
      renderAll(true)
    } catch (e) {
      scroller.innerHTML = `<div class="hd"><div class="t"><h1>Net Worth</h1></div></div><div class="err" role="alert"><b>Couldn’t open your balance sheet</b><p>${esc(e?.message || 'Storage is not reachable right now.')}</p><button data-act="retry">Retry</button></div>`
      scroller.querySelector('[data-act=retry]').addEventListener('click', () => {
        scroller.innerHTML = '<div class="sk" style="height:300px;border-radius:26px;margin-top:50px"></div>'
        boot()
      })
    }
  }
  await boot()
}
