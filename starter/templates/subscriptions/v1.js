// nexow:mobile-ready
// Subscriptions — every recurring charge in one place: what you pay per month and per year,
// when each one renews, and where the money goes. An ink "statement card" carries the total
// (tap it to flip month / year), a renewal calendar shows charge days as coloured monograms,
// and the list is sorted by what renews next.
//
// STORAGE (ctx.store, one key per subscription so two devices never clobber each other)
//   sub:<id> -> { id, name, amount (integer cents), cycle: 'week'|'month'|'quarter'|'year',
//                 anchor: 'YYYY-MM-DD' (a charge day; every renewal is anchor + k cycles),
//                 cat (category key), color (palette key), trial (bool: anchor is the first
//                 paid charge after a free trial), paused (bool: kept but not counted),
//                 created (ms), sample? (true on the first-run examples) }
//   meta     -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI prefs only: per ('month'|'year'), sort ('next'|'cost'|'az'), currency.
// Dates are LOCAL calendar days (getFullYear/getMonth/getDate), so DST never shifts a renewal.
// Nothing here touches the network: prices are whatever the user typed, totals are computed
// on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('sbw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })

  // ───────────────────────── colour helpers ─────────────────────────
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

  // Categories double as the colour palette: a subscription takes its category's colour
  // unless the user picks another swatch.
  const CATS = [
    { k: 'video', n: 'Video & TV', c: '#ef4f4a' },
    { k: 'music', n: 'Music & Audio', c: '#8b5cf6' },
    { k: 'cloud', n: 'Cloud & Storage', c: '#2f8fe0' },
    { k: 'apps', n: 'Apps & AI', c: '#0fa596' },
    { k: 'news', n: 'News & Reading', c: '#e8920c' },
    { k: 'fitness', n: 'Health & Fitness', c: '#e2468f' },
    { k: 'gaming', n: 'Gaming', c: '#22a84f' },
    { k: 'shopping', n: 'Shopping', c: '#f26b1f' },
    { k: 'utilities', n: 'Phone & Utilities', c: '#5b6b82' },
    { k: 'other', n: 'Other', c: '#9c8f7e' }
  ]
  const CAT = Object.fromEntries(CATS.map((c) => [c.k, c]))
  const colOf = (k) => (CAT[k] || CAT.other).c
  const CYCLES = [
    { k: 'week', n: 'Weekly', s: 'week', short: 'wk', months: 0, perMonth: 52 / 12 },
    { k: 'month', n: 'Monthly', s: 'month', short: 'mo', months: 1, perMonth: 1 },
    { k: 'quarter', n: 'Quarterly', s: 'quarter', short: 'qtr', months: 3, perMonth: 1 / 3 },
    { k: 'year', n: 'Yearly', s: 'year', short: 'yr', months: 12, perMonth: 1 / 12 }
  ]
  const CYC = Object.fromEntries(CYCLES.map((c) => [c.k, c]))
  // Typical US list prices, offered as one-tap starting points in the sheet. The user edits
  // them to match their own plan — nothing here claims to be a live price.
  const POPULAR = [
    ['Netflix', 1549, 'month', 'video'], ['Spotify', 1199, 'month', 'music'], ['YouTube Premium', 1399, 'month', 'video'],
    ['Disney+', 999, 'month', 'video'], ['iCloud+', 299, 'month', 'cloud'], ['Amazon Prime', 13900, 'year', 'shopping'],
    ['ChatGPT Plus', 2000, 'month', 'apps'], ['Apple Music', 1099, 'month', 'music'], ['Google One', 199, 'month', 'cloud'],
    ['Xbox Game Pass', 1999, 'month', 'gaming'], ['Max', 999, 'month', 'video'], ['Gym', 4000, 'month', 'fitness']
  ]
  const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY', 'SEK', 'INR', 'BRL', 'MXN', 'SGD']

  // ───────────────────────── formats ─────────────────────────
  const LOC = 'en-US'
  const st = ctx.state || {}
  let CUR = CURRENCIES.includes(st.currency) ? st.currency : 'USD'
  let MONEY, MONEY0, DIGITS = 2, SYM = '$'
  function setCurrency(code) {
    CUR = CURRENCIES.includes(code) ? code : 'USD'
    MONEY = new Intl.NumberFormat(LOC, { style: 'currency', currency: CUR })
    DIGITS = MONEY.resolvedOptions().maximumFractionDigits
    MONEY0 = new Intl.NumberFormat(LOC, { style: 'currency', currency: CUR, maximumFractionDigits: 0, minimumFractionDigits: 0 })
    SYM = MONEY.formatToParts(1).find((p) => p.type === 'currency')?.value || CUR
  }
  setCurrency(CUR)
  // amounts are stored in hundredths whatever the currency, so switching the symbol never
  // rescales what the user typed (a ¥ formatter just shows no decimals)
  const unit = () => 100
  const money = (c) => MONEY.format((c || 0) / unit())
  const money0 = (c) => MONEY0.format(Math.round((c || 0) / unit()))
  const moneyParts = (c) => {
    const s = MONEY.format((c || 0) / unit())
    const i = s.lastIndexOf('.')
    return DIGITS && i > 0 ? [s.slice(0, i), s.slice(i)] : [s, '']
  }
  const nf = new Intl.NumberFormat(LOC)
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y || 2000, (m || 1) - 1, d || 1) }
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || '')) && !isNaN(parseKey(k))
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayD = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()) }
  const dayDiff = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 864e5)
  const fmtMonY = new Intl.DateTimeFormat(LOC, { month: 'long', year: 'numeric' })
  const fmtMonth = new Intl.DateTimeFormat(LOC, { month: 'long' })
  const fmtMD = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtMDY = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', year: 'numeric' })
  const fmtWMD = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const shortDate = (k) => (parseKey(k).getFullYear() === parseKey(today).getFullYear() ? fmtMD : fmtMDY).format(parseKey(k))
  const rel = (days) => days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days < 14 ? `in ${days} days` : days < 60 ? `in ${Math.round(days / 7)} weeks` : `in ${Math.round(days / 30.4)} months`
  const mono = (name) => {
    const w = String(name || '?').trim().split(/[\s\-–—_/]+/).filter(Boolean)
    const a = (w[0] || '?')[0] || '?'
    const b = w.length > 1 && /^[A-Za-z]/.test(w[1]) ? w[1][0] : ''
    return (a.toUpperCase() + b.toUpperCase()).slice(0, 2)
  }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    l: '<path d="M14.5 6l-6 6 6 6"/>',
    r: '<path d="M9.5 6l6 6-6 6"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    renew: '<path d="M20 11a8 8 0 0 0-14.3-4.6L4 8"/><path d="M4 3.5V8h4.5"/><path d="M4 13a8 8 0 0 0 14.3 4.6L20 16"/><path d="M20 20.5V16h-4.5"/>',
    gift: '<path d="M4 11h16v9H4zM3 7.5h18V11H3zM12 7.5V20"/><path d="M12 7.5C10 3.5 6.5 4.5 7.5 7.5M12 7.5c2-4 5.5-3 4.5 0"/>',
    pause: '<path d="M9 5v14M15 5v14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    globe: '<path d="M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z"/><path d="M3.5 12h17M12 3c2.5 2.5 3.6 5.6 3.6 9s-1.1 6.5-3.6 9c-2.5-2.5-3.6-5.6-3.6-9S9.5 5.5 12 3z"/>'
  }

  // ───────────────────────── renewal math ─────────────────────────
  // Month-based cycles are anchored, not chained: the k-th renewal is anchor + k·step months,
  // clamped to the month's last day, so a 31st keeps landing on the 31st when it exists.
  function addMonthsKey(k, n) {
    const d = parseKey(k), y = d.getFullYear(), m = d.getMonth() + n
    const last = new Date(y, m + 1, 0).getDate()
    return keyOf(new Date(y, m, Math.min(d.getDate(), last)))
  }
  function nthCharge(s, n) {
    const c = CYC[s.cycle] || CYC.month
    return c.months ? addMonthsKey(s.anchor, n * c.months) : keyOf(addDays(parseKey(s.anchor), 7 * n))
  }
  // index of the first charge on or after day `k` (charges never happen before the anchor)
  function firstIndexFrom(s, k) {
    if (s.anchor >= k) return 0
    const c = CYC[s.cycle] || CYC.month
    if (!c.months) return Math.ceil(dayDiff(s.anchor, k) / 7)
    const a = parseKey(s.anchor), b = parseKey(k)
    let n = Math.max(0, Math.floor(((b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth()) / c.months) - 1)
    while (nthCharge(s, n) < k) n++
    return n
  }
  const nextCharge = (s, from = today) => nthCharge(s, firstIndexFrom(s, from))
  function chargesBetween(s, a, b) { // inclusive day keys
    const out = []
    if (s.paused) return out
    for (let n = firstIndexFrom(s, a), k = nthCharge(s, n); k <= b && out.length < 40; n++, k = nthCharge(s, n)) out.push(k)
    return out
  }
  const perMonth = (s) => s.paused ? 0 : s.amount * (CYC[s.cycle] || CYC.month).perMonth

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'sb-app'
  app.innerHTML = `
<style>
#root.sbw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.sbw>#sb-app{overflow:hidden!important;min-height:0}
#sb-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#sb-app *{box-sizing:border-box}
#root #sb-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s}
#root #sb-app svg{max-height:none!important}
#root #sb-app h1,#root #sb-app h2,#root #sb-app p,#root #sb-app label{overflow-wrap:normal}
#sb-app .ic{width:20px;height:20px;flex:none}
#sb-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#sb-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#sb-app .hd .t{flex:1;min-width:0}
#sb-app .eyebrow{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #sb-app .new{width:48px;height:48px;border-radius:24px;flex:none;display:grid;place-items:center;background:var(--btn);color:var(--btn-ink);box-shadow:var(--btn-shadow);margin-bottom:2px}
#sb-app .new .ic{width:24px;height:24px}
#root #sb-app :is(.new,.card-total,.seg button,.cday,.navb,.row,.cta,.pop,.chip,.sw,.swc,.save,.del,.iconbtn,.ghost,.cur,.lnk):active{transform:scale(.96)}
/* statement card */
#sb-app .stmt{position:relative;margin-top:16px;padding:16px 18px 16px;border-radius:26px;background:var(--ink);color:#f4f7ea;overflow:hidden;box-shadow:var(--ink-shadow);border:var(--ink-border);animation:sb-in .5s both}
#sb-app .stmt::before{content:"";position:absolute;right:-70px;top:-90px;width:240px;height:240px;border-radius:50%;background:radial-gradient(circle,color-mix(in srgb,var(--lime) 34%,transparent),transparent 66%);pointer-events:none}
#sb-app .stmt::after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(115deg,rgba(255,255,255,.025) 0 2px,transparent 2px 9px);pointer-events:none}
#sb-app .stmt>*{position:relative;z-index:1}
#sb-app .st-top{display:flex;align-items:center;justify-content:space-between;gap:10px}
#sb-app .st-lab{font-size:12px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--lime);white-space:nowrap}
#sb-app .seg{display:inline-flex;padding:3px;border-radius:15px;background:rgba(255,255,255,.09);flex:none}
#root #sb-app .seg button{height:28px;padding:0 11px;border-radius:12px;font-size:13px;font-weight:750;color:rgba(244,247,234,.62)}
#root #sb-app .seg button.on{background:var(--lime);color:#14170b}
#root #sb-app .card-total{display:flex;align-items:baseline;gap:6px;margin-top:10px;text-align:left;width:max-content;max-width:100%!important;color:#fff}
#sb-app .card-total b{font-size:54px;line-height:1;font-weight:850;letter-spacing:-.045em}
#sb-app .card-total b small{font-size:28px;letter-spacing:-.02em;opacity:.55;font-weight:800}
#sb-app .card-total span{font-size:17px;font-weight:750;color:rgba(244,247,234,.62)}
#sb-app .card-total.flip b{animation:sb-flip .36s cubic-bezier(.2,.8,.2,1)}
#sb-app .st-sub{margin-top:6px;font-size:14px;font-weight:600;color:rgba(244,247,234,.7);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .st-sub em{font-style:normal;color:#fff;font-weight:750}
#sb-app .stack{display:flex;gap:3px;height:10px;margin-top:14px;border-radius:5px;overflow:hidden}
#sb-app .stack i{display:block;height:100%;border-radius:2px;min-width:4px;background:var(--pc);animation:sb-grow .7s cubic-bezier(.2,.8,.2,1) both;transform-origin:left}
#sb-app .st-next{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 12px 10px 10px;border-radius:18px;background:rgba(255,255,255,.07);box-shadow:inset 0 0 0 1px rgba(255,255,255,.06)}
#sb-app .st-next .nt{flex:1;min-width:0}
#sb-app .st-next .nt small{display:block;font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:rgba(244,247,234,.55)}
#sb-app .st-next .nt b{display:block;font-size:15.5px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .st-next .na{text-align:right;flex:none}
#sb-app .st-next .na b{display:block;font-size:16px;font-weight:800}
#sb-app .st-next .na small{display:block;font-size:12.5px;font-weight:700;color:var(--lime)}
/* monogram */
#sb-app .mg{flex:none;width:44px;height:44px;border-radius:14px;display:grid;place-items:center;font-size:16px;font-weight:850;letter-spacing:-.02em;color:#fff;background:linear-gradient(150deg,color-mix(in srgb,var(--pc) 78%,#fff),var(--pc) 60%);box-shadow:inset 0 0 0 1px rgba(255,255,255,.14)}
#sb-app .mg.sm{width:36px;height:36px;border-radius:12px;font-size:13.5px}
/* calendar */
#sb-app .cal{margin-top:14px;padding:12px 12px 12px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:sb-in .5s .05s both}
#sb-app .cal-h{display:flex;align-items:center;gap:6px;padding:0 2px 0 6px}
#sb-app .cal-h b{flex:1;min-width:0;font-size:17px;font-weight:800;letter-spacing:-.01em;white-space:nowrap}
#sb-app .cal-h b small{font-size:13px;font-weight:650;color:var(--mu);letter-spacing:0;margin-left:6px}
#root #sb-app .navb{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;background:var(--sf2);color:var(--tx)}
#root #sb-app .navb[disabled]{opacity:.35}
#sb-app .navb .ic{width:18px;height:18px}
#sb-app .dow{display:grid;grid-template-columns:repeat(7,1fr);margin-top:10px;font-size:11px;font-weight:750;color:var(--mu);text-align:center;letter-spacing:.04em}
#sb-app .days{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;margin-top:4px}
#root #sb-app .cday{position:relative;height:46px;border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding-top:5px;gap:3px;font-size:14px;font-weight:650;color:var(--tx)}
#root #sb-app .cday.out{visibility:hidden;pointer-events:none}
#root #sb-app .cday.past{color:var(--mu)}
#root #sb-app .cday.today{background:var(--ac-soft);color:var(--ac);font-weight:850}
#root #sb-app .cday.sel{background:var(--btn);color:var(--btn-ink)}
#sb-app .cday .dots{display:flex;justify-content:center;height:18px}
#sb-app .cday .dot{width:17px;height:17px;border-radius:6px;display:grid;place-items:center;font-size:9px;font-weight:850;color:#fff;background:var(--pc);box-shadow:0 0 0 2px var(--sf)}
#sb-app .cday .dot+.dot{margin-left:2px}
#sb-app .cday.past .dot{opacity:.42}
#sb-app .cday.sel .dot{box-shadow:0 0 0 2px var(--btn)}
#sb-app .cday .more{font-size:9.5px;font-weight:850;margin-left:2px;align-self:center}
#sb-app .cal-f{display:flex;align-items:center;gap:10px;margin-top:10px;padding:10px 6px 0;border-top:1px solid var(--hair);font-size:13.5px;font-weight:600;color:var(--mu);min-height:34px}
#sb-app .cal-f b{color:var(--tx);font-weight:800}
#sb-app .dlist{display:flex;flex-direction:column;gap:6px;margin-top:8px}
#sb-app .dl{display:flex;align-items:center;gap:10px;padding:6px 6px;border-radius:14px;background:var(--sf2);animation:sb-in .3s both}
#sb-app .dl .dn{flex:1;min-width:0;font-size:14.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .dl .dn small{display:block;font-size:12px;color:var(--mu);font-weight:550}
#sb-app .dl .da{font-size:15px;font-weight:800;padding-right:6px}
/* list */
#sb-app .sec{display:flex;align-items:center;gap:10px;margin:24px 2px 10px}
#sb-app .sec .stt{flex:1;min-width:0;font-size:13px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#sb-app .sec .stt i{font-style:normal;display:inline-grid;place-items:center;min-width:22px;height:20px;padding:0 6px;margin-left:6px;border-radius:10px;background:var(--sf2);color:var(--tx);font-size:12px;letter-spacing:0}
#sb-app .seg2{display:inline-flex;padding:3px;border-radius:14px;background:var(--sf2);flex:none}
#root #sb-app .seg2 button{height:28px;padding:0 10px;border-radius:11px;font-size:12.5px;font-weight:750;color:var(--mu)}
#root #sb-app .seg2 button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#sb-app .list{display:flex;flex-direction:column;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden}
#root #sb-app .row{display:flex;align-items:center;gap:12px;width:100%;min-height:68px;padding:10px 14px 10px 12px;text-align:left;background:var(--sf);animation:sb-in .4s both;position:relative}
#sb-app .row+.row::before{content:"";position:absolute;left:68px;right:0;top:0;height:1px;background:var(--hair)}
#sb-app .row .rt{flex:1;min-width:0}
#sb-app .row .rt b{display:block;font-size:16px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .row .rt small{display:flex;align-items:center;gap:6px;margin-top:2px;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden}
#sb-app .row .ra{flex:none;text-align:right;display:flex;flex-direction:column;align-items:flex-end;gap:4px}
#sb-app .row .ra b{font-size:16px;font-weight:800;letter-spacing:-.01em}
#sb-app .row .ra b small{font-size:12px;font-weight:700;color:var(--mu);letter-spacing:0}
#sb-app .tag{display:inline-flex;align-items:center;gap:3px;height:20px;padding:0 7px;border-radius:10px;font-size:11px;font-weight:800;letter-spacing:.02em;white-space:nowrap;background:var(--sf2);color:var(--mu)}
#sb-app .tag .ic{width:11px;height:11px}
#sb-app .tag.soon{background:var(--warn-soft);color:var(--warn)}
#sb-app .tag.now{background:var(--btn);color:var(--btn-ink)}
#sb-app .tag.trial{background:var(--ac-soft);color:var(--ac)}
#sb-app .tag.ex{background:transparent;color:var(--mu);padding:0;height:auto}
#sb-app .row.paused{opacity:.55}
#sb-app .row.paused .mg{filter:grayscale(1)}
/* categories */
#sb-app .cats{padding:14px 16px 10px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#sb-app .crow{display:grid;grid-template-columns:1fr auto;gap:2px 10px;align-items:center;padding:6px 0}
#sb-app .crow .cn{display:flex;align-items:center;gap:8px;font-size:14.5px;font-weight:700;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .crow .cn i{width:10px;height:10px;border-radius:4px;background:var(--pc);flex:none}
#sb-app .crow .cv{font-size:14px;font-weight:800;text-align:right;white-space:nowrap}
#sb-app .crow .cv small{color:var(--mu);font-weight:650;margin-left:6px}
#sb-app .crow .cb{grid-column:1/-1;height:6px;border-radius:3px;background:var(--sf2);overflow:hidden}
#sb-app .crow .cb i{display:block;height:100%;border-radius:3px;background:var(--pc);animation:sb-grow .8s cubic-bezier(.2,.8,.2,1) both;transform-origin:left}
#sb-app .insight{margin:6px 0 4px;padding:10px 12px;border-radius:16px;background:var(--sf2);font-size:13.5px;font-weight:600;color:var(--mu);line-height:1.4}
#sb-app .insight b{color:var(--tx)}
#sb-app .foot{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:18px;flex-wrap:wrap}
#root #sb-app .cur{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:13.5px;font-weight:750;display:inline-flex;align-items:center;gap:6px;color:var(--tx)}
#sb-app .cur .ic{width:16px;height:16px;color:var(--ac)}
#sb-app .hint{margin:12px 8px 0;text-align:center;font-size:12.5px;color:var(--mu)}
#sb-app .banner{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:14px;font-weight:650;animation:sb-in .45s both}
#sb-app .banner .bt{flex:1;min-width:0;line-height:1.3}
#sb-app .banner .bt small{display:block;color:var(--mu);font-size:12.5px;font-weight:500;margin-top:1px}
#root #sb-app .ghost{height:34px;padding:0 13px;border-radius:17px;background:var(--sf);color:var(--ac);font-size:13.5px;font-weight:750;border:var(--border);box-shadow:var(--shadow)}
/* empty / error / skeleton */
#sb-app .empty{margin-top:16px;padding:26px 20px 22px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;animation:sb-in .5s both}
#sb-app .empty .art{position:relative;width:170px;height:108px;margin:0 auto 14px}
#sb-app .empty .art .cc{position:absolute;width:118px;height:76px;border-radius:14px;background:var(--ink);box-shadow:0 10px 24px rgba(0,0,0,.18)}
#sb-app .empty .art .cc::after{content:"";position:absolute;left:12px;bottom:14px;width:46px;height:6px;border-radius:3px;background:var(--lime);box-shadow:0 -14px 0 -1px rgba(255,255,255,.18)}
#sb-app .empty .art .c1{left:8px;top:22px;transform:rotate(-9deg);opacity:.6}
#sb-app .empty .art .c2{left:44px;top:12px;transform:rotate(5deg)}
#sb-app .empty .art .bub{position:absolute;right:0;top:0;width:44px;height:44px;border-radius:15px;display:grid;place-items:center;color:#14170b;background:var(--lime);animation:sb-bob 3s ease-in-out infinite}
#sb-app .empty h2{margin:0;font-size:21px;font-weight:800;letter-spacing:-.01em}
#sb-app .empty p{margin:6px 0 16px;color:var(--mu);font-size:14.5px}
#root #sb-app .cta{height:50px;padding:0 24px;border-radius:25px;background:var(--btn);color:var(--btn-ink);font-weight:800;font-size:16px;display:inline-flex;align-items:center;gap:8px;box-shadow:var(--btn-shadow)}
#root #sb-app .lnk{height:40px;padding:0 14px;margin-top:6px;border-radius:20px;color:var(--ac);font-size:14.5px;font-weight:750}
#sb-app .pops{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:14px}
#root #sb-app .pop{height:40px;padding:0 14px 0 6px;border-radius:20px;background:var(--sf2);font-size:14px;font-weight:700;display:inline-flex;align-items:center;gap:7px;flex:none}
#sb-app .pop .mg{width:28px;height:28px;border-radius:10px;font-size:11px}
#sb-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:sb-sh 1.2s linear infinite;border-radius:18px}
#sb-app .err{margin-top:30px;padding:24px;text-align:center;background:var(--sf);border-radius:24px;border:var(--border);box-shadow:var(--shadow)}
#sb-app .err b{display:block;font-size:18px}
#sb-app .err p{color:var(--mu);margin:6px 0 16px}
/* sheet */
#sb-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #sb-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#sb-app .layer.show{display:block}
#sb-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#sb-app .layer.open .scrim{opacity:1}
#root #sb-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:92%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#root #sb-app .layer.open .panel{transform:translateY(0)}
#root #sb-app .panel.drag{transition:none}
#sb-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#sb-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#sb-app .sbody{overflow-y:auto;padding:0 18px 0;overscroll-behavior:contain;min-height:0}
#sb-app .shd{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}
#sb-app .shd b{font-size:19px;font-weight:800}
#root #sb-app .iconbtn{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;color:var(--mu);background:var(--sf2)}
#sb-app .prev{display:flex;align-items:center;gap:12px;padding:12px 14px 12px 12px;border-radius:20px;background:var(--ink);color:#f4f7ea;border:var(--ink-border)}
#sb-app .prev .pv{flex:1;min-width:0}
#sb-app .prev .pv b{display:block;font-size:17px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .prev .pv small{display:block;font-size:13px;font-weight:650;color:rgba(244,247,234,.66);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sb-app .prev .pa{text-align:right;flex:none}
#sb-app .prev .pa b{display:block;font-size:20px;font-weight:850;letter-spacing:-.02em;white-space:nowrap}
#sb-app .prev .pa small{display:block;font-size:12px;font-weight:700;color:var(--lime);white-space:nowrap}
#sb-app .lbl{display:block;margin:16px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#sb-app .lbl em{font-style:normal;text-transform:none;letter-spacing:0;font-weight:550;margin-left:6px}
#root #sb-app .fld{width:100%;height:50px;min-height:0;border:1.5px solid var(--hair);border-radius:16px;padding:0 14px;background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:650;outline:0;user-select:text;-webkit-user-select:text;-webkit-appearance:none;appearance:none;display:block}
#root #sb-app .fld:focus{border-color:var(--ac);box-shadow:0 0 0 4px var(--ac-soft)}
#sb-app .fld::placeholder{color:var(--mu);opacity:.8}
#sb-app .amt{position:relative}
#sb-app .amt span{position:absolute;left:14px;top:0;height:50px;display:flex;align-items:center;font-size:17px;font-weight:750;color:var(--mu);pointer-events:none}
#root #sb-app .amt .fld{padding-left:var(--pl,30px);font-size:20px!important;font-weight:800}
#root #sb-app .hs{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding-bottom:2px;margin:0 -18px;padding-left:18px;padding-right:18px;width:calc(100% + 36px);max-width:none!important}
#sb-app .hs::-webkit-scrollbar{display:none}
#sb-app .hs::after{content:"";flex:0 0 4px}
#sb-app .note{font-size:12px;color:var(--mu);margin:6px 2px 0}
#sb-app .cyc{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:4px;border-radius:16px;background:var(--sf2)}
#root #sb-app .cyc button{height:40px;border-radius:12px;font-size:14px;font-weight:750;color:var(--mu)}
#root #sb-app .cyc button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(0,0,0,.14)}
#root #sb-app .chip{height:34px;padding:0 12px;border-radius:17px;background:var(--sf2);font-size:13.5px;font-weight:700;color:var(--tx);flex:none;display:inline-flex;align-items:center;gap:6px}
#root #sb-app .chip.on{background:color-mix(in srgb,var(--pc,var(--ac)) 18%,var(--sf));box-shadow:inset 0 0 0 2px var(--pc,var(--ac));color:var(--tx)}
#sb-app .chip i{width:9px;height:9px;border-radius:3px;background:var(--pc)}
#sb-app .wrap{display:flex;flex-wrap:wrap;gap:6px}
#sb-app .tgl{display:flex;align-items:center;gap:12px;min-height:52px;padding:0 2px}
#sb-app .tgl .tg{flex:1;min-width:0;font-size:15.5px;font-weight:650}
#sb-app .tgl .tg small{display:block;font-size:12.5px;color:var(--mu);font-weight:500}
#root #sb-app .sw{position:relative;width:52px;height:32px;border-radius:16px;background:var(--hair);flex:none;transition:background .2s}
#sb-app .sw::after{content:"";position:absolute;left:3px;top:3px;width:26px;height:26px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25);transition:transform .22s cubic-bezier(.3,1.4,.5,1)}
#root #sb-app .sw.on{background:var(--ac)}
#sb-app .sw.on::after{transform:translateX(20px)}
#sb-app .sws{display:grid;grid-template-columns:repeat(10,1fr);gap:6px}
#root #sb-app .swc{height:32px;border-radius:11px;background:var(--pc);position:relative}
#sb-app .swc.on::after{content:"";position:absolute;inset:-4px;border-radius:14px;border:2.5px solid var(--pc)}
#sb-app .sact{position:sticky;bottom:0;z-index:2;display:flex;gap:10px;margin-top:8px;padding:10px 0 8px;background:var(--sf);box-shadow:-18px 0 0 var(--sf),18px 0 0 var(--sf)}
#sb-app .sact::before{content:"";position:absolute;left:0;right:0;top:-18px;height:18px;background:linear-gradient(180deg,transparent,var(--sf));pointer-events:none}
#root #sb-app .del{height:52px;padding:0 18px;border-radius:26px;color:var(--del);background:color-mix(in srgb,var(--del) 11%,transparent);font-weight:750;font-size:15px;display:flex;align-items:center;gap:6px}
#root #sb-app .save{flex:1;height:52px;border-radius:26px;background:var(--btn);color:var(--btn-ink);font-weight:800;font-size:16.5px;transition:opacity .2s,transform .14s}
#root #sb-app .save[disabled]{opacity:.4}
#sb-app .serr{min-height:18px;margin-top:10px;font-size:13px;color:var(--del);text-align:center;font-weight:600}
#sb-app .curs{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#root #sb-app .curs button{height:52px;border-radius:16px;background:var(--sf2);display:flex;align-items:center;gap:10px;padding:0 14px;font-size:15px;font-weight:750;text-align:left}
#root #sb-app .curs button.on{box-shadow:inset 0 0 0 2px var(--ac);background:var(--ac-soft)}
#sb-app .curs button span{margin-left:auto;color:var(--mu);font-weight:700}
/* toast + fx */
#root #sb-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:15;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:#15170f;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #sb-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#sb-app .toast span{overflow:hidden;text-overflow:ellipsis}
#root #sb-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.12);color:#c8f53f;font-weight:750}
#sb-app .toast.noact{padding-right:16px}
#sb-app .toast.noact button{display:none}
#root #sb-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#sb-app.compact .scroll{padding:10px 12px 12px}
#root #sb-app.compact :is(.cal,.cats,.banner,.hint,.foot,.st-next,.sec,.stack,.pops,.lnk,.secc){display:none}
#sb-app.compact h1{font-size:22px}
#sb-app.compact .eyebrow{font-size:11px}
#root #sb-app.compact .new{width:40px;height:40px}
#sb-app.compact .hd{padding:0}
#sb-app.compact .stmt{margin-top:10px;padding:12px 14px;border-radius:22px}
#sb-app.compact .card-total{margin-top:4px}
#sb-app.compact .card-total b{font-size:38px}
#sb-app.compact .card-total b small{font-size:20px}
#sb-app.compact .st-sub{font-size:13px;margin-top:2px}
#sb-app.compact .list{margin-top:10px;border-radius:20px}
#root #sb-app.compact .row{min-height:52px;padding:6px 12px 6px 10px}
#sb-app.compact .row .mg{width:34px;height:34px;border-radius:11px;font-size:13px}
#sb-app.compact .row+.row::before{left:56px}
#sb-app.compact .row .rt b{font-size:15px}
#sb-app.compact .row .ra .tag{display:none}
#sb-app.compact .empty{margin-top:10px;padding:14px}
#sb-app.compact .empty .art,#sb-app.compact .empty p{display:none}
@keyframes sb-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes sb-flip{0%{opacity:0;transform:translateY(12px) scale(.94)}100%{opacity:1;transform:none}}
@keyframes sb-grow{from{transform:scaleX(0)}to{transform:none}}
@keyframes sb-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes sb-bob{0%,100%{transform:translateY(0) rotate(-6deg)}50%{transform:translateY(-6px) rotate(6deg)}}
@media (prefers-reduced-motion:reduce){#sb-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Subscription"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)

  let dark = false
  function applyVars(th) {
    const theme = th && typeof th === 'object' ? th : ctx.theme
    dark = !!theme?.dark
    const c = theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const lime = '#c8f53f'
    const ac = dark ? lime : '#4b7406'
    const bg = dark ? mix(bg0, '#161a0b', 0.35) : mix(bg0, '#eef2e1', 0.75)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.055) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', '#4b5a1c', 0.06),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.46),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#2c3510', 0.1),
      '--ac': ac,
      '--ac-soft': dark ? mix(bg, lime, 0.16) : mix('#ffffff', '#6f9e12', 0.13),
      '--lime': lime,
      '--ink': dark ? mix(bg, '#ffffff', 0.07) : '#15170f',
      '--ink-border': dark ? `1px solid ${mix(bg, lime, 0.22)}` : '1px solid transparent',
      '--ink-shadow': dark ? 'none' : '0 18px 36px rgba(21,23,15,.24)',
      '--btn': dark ? lime : '#15170f',
      '--btn-ink': dark ? '#15170f' : lime,
      '--btn-shadow': dark ? '0 6px 18px rgba(200,245,63,.18)' : '0 6px 16px rgba(21,23,15,.22)',
      '--warn': dark ? '#ffb057' : '#b45309',
      '--warn-soft': dark ? 'rgba(255,176,87,.16)' : '#fdf0dc',
      '--del': dark ? '#f87171' : '#dc2626',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(30,40,10,.05), 0 8px 24px rgba(30,40,10,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(18,22,8,.32)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }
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
  try { const ro = new ResizeObserver(() => { const was = app.classList.contains('compact'); sizeCheck(); if (was !== app.classList.contains('compact') && loaded) renderAll(false) }); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:120px;height:12px;border-radius:6px"></div><div class="sk" style="width:210px;height:34px;border-radius:10px;margin-top:8px"></div></div><div class="sk" style="width:48px;height:48px;border-radius:50%"></div></div>
<div class="sk" style="height:236px;margin-top:16px;border-radius:26px"></div>
<div class="sk" style="height:300px;margin-top:14px;border-radius:24px"></div>
<div class="sk" style="height:140px;margin-top:24px;border-radius:24px"></div>`

  // ───────────────────────── one rAF loop (number tween + coin burst) ─────────────────────────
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

  let lastTotal = null
  function paintTotal(el, cents) {
    const [a, b] = moneyParts(cents)
    el.innerHTML = `${esc(a)}<small>${esc(b)}</small>`
  }
  function tweenTotal(el, to) {
    if (!el) return
    const from = lastTotal
    lastTotal = to
    if (reduced || from === null || from === to) { paintTotal(el, to); return }
    for (const t of fx) if (t.total) fx.delete(t)
    let t0 = 0
    fx.add({ total: true, step(now) { if (!t0) t0 = now; const p = Math.min(1, (now - t0) / 650); const e = 1 - Math.pow(1 - p, 3); paintTotal(el, Math.round(from + (to - from) * e)); return p < 1 }, end() { paintTotal(el, to) } })
    paintTotal(el, from)
    kick()
  }
  // a little burst of lime "coins" — fired when a subscription is removed (money back)
  let fxCanvas = null
  function coins(x, y) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = H * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const ps = Array.from({ length: 34 }, () => {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4, v = 3 + Math.random() * 5
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, r: 4 + Math.random() * 4, spin: Math.random() * 6, vs: 0.1 + Math.random() * 0.2, life: 1 }
    })
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(2.2, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vy += 0.24 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.spin += p.vs * dt; p.life -= 0.012 * dt
          if (p.y > H + 20) p.life = 0
          if (p.life <= 0) continue
          alive++
          const w = Math.abs(Math.cos(p.spin)) * p.r
          g.globalAlpha = Math.min(1, p.life * 1.5)
          g.fillStyle = '#c8f53f'; g.beginPath(); g.ellipse(p.x, p.y, Math.max(0.6, w), p.r, 0, 0, 6.283); g.fill()
          g.fillStyle = '#7fa318'; g.beginPath(); g.ellipse(p.x, p.y, Math.max(0.3, w * 0.5), p.r * 0.5, 0, 0, 6.283); g.fill()
        }
        g.globalAlpha = 1
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, H) }
    })
    kick()
  }

  // ───────────────────────── state ─────────────────────────
  const subs = new Map()
  let today = keyOf(todayD())
  let per = st.per === 'year' ? 'year' : 'month'
  let sort = ['next', 'cost', 'az'].includes(st.sort) ? st.sort : 'next'
  let calOff = 0 // months from the current one
  let selDay = null
  const save = (patch) => { try { ctx.setState?.(patch) } catch {} }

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

  const put = (s) => Promise.resolve().then(() => ctx.store.put('sub:' + s.id, s)).catch(() => toast('Couldn’t save — check your connection'))
  const del = (id) => Promise.resolve().then(() => ctx.store.delete('sub:' + id)).catch(() => toast('Couldn’t delete — check your connection'))

  function sanitize(v) {
    if (!v || typeof v !== 'object' || !v.id || !validKey(v.anchor)) return null
    const amount = Math.round(Number(v.amount))
    if (!Number.isFinite(amount) || amount < 0) return null
    return {
      id: String(v.id), name: String(v.name || 'Subscription').slice(0, 60), amount: Math.min(amount, 1e9),
      cycle: CYC[v.cycle] ? v.cycle : 'month', anchor: v.anchor,
      cat: CAT[v.cat] ? v.cat : 'other', color: CAT[v.color] ? v.color : (CAT[v.cat] ? v.cat : 'other'),
      trial: !!v.trial, paused: !!v.paused, created: Number(v.created) || Date.now(), sample: !!v.sample
    }
  }

  function samples() {
    const T = parseKey(today)
    const off = (n) => keyOf(addDays(T, n))
    const back = (n, months) => addMonthsKey(off(n), -months) // renews in n days, started `months` ago
    const mk = (name, amount, cycle, cat, anchor, extra = {}) => ({ id: 'ex-' + uid(), name, amount, cycle, cat, color: cat, anchor, trial: false, paused: false, created: Date.now(), sample: true, ...extra })
    return [
      mk('Netflix', 1549, 'month', 'video', back(2, 14)),
      mk('Spotify', 1199, 'month', 'music', back(9, 30)),
      mk('iCloud+', 299, 'month', 'cloud', back(-3, 40)),
      mk('Adobe Creative Cloud', 5999, 'month', 'apps', back(17, 8)),
      mk('Amazon Prime', 13900, 'year', 'shopping', addMonthsKey(off(64), -12)),
      mk('Gym membership', 4000, 'month', 'fitness', back(5, 6)),
      mk('The Daily Times', 2500, 'quarter', 'news', addMonthsKey(off(38), -3)),
      mk('Duolingo Super', 8499, 'year', 'apps', off(3), { trial: true, color: 'gaming' }),
      mk('Phone plan', 3500, 'month', 'utilities', back(12, 20))
    ]
  }

  // ───────────────────────── load ─────────────────────────
  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    subs.clear()
    let seeded = false
    for (const r of rows || []) {
      if (r?.key === 'meta') { seeded = !!r.value?.seeded; continue }
      if (!String(r?.key || '').startsWith('sub:')) continue
      const s = sanitize(r.value)
      if (s) subs.set(s.id, s)
    }
    if (!seeded && !subs.size) {
      for (const s of samples()) { subs.set(s.id, s); put(s) }
    }
    if (!seeded) Promise.resolve().then(() => ctx.store.put('meta', { seeded: true })).catch(() => {})
    loaded = true
    renderAll(true)
    armMidnight()
  }
  function showError(e) {
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">Recurring charges</div><h1>Subscriptions</h1></div></div>
<div class="err"><b>Couldn’t load your subscriptions</b><p>${esc(e?.message || 'Something went wrong.')}</p><button class="cta" data-act="retry">Retry</button></div>`
  }
  // the day rolls over at midnight: re-sort renewals without needing a reload
  let midT = 0
  function armMidnight() {
    clearTimeout(midT)
    const n = new Date(), next = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 5)
    midT = setTimeout(() => { today = keyOf(todayD()); if (loaded) renderAll(false); armMidnight() }, Math.min(next - n, 2147000000))
  }
  cleanups.push(() => clearTimeout(midT))
  cleanups.push(ctx.onPause?.(() => { clearTimeout(midT); stopFx() }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { if (!loaded) return; const t = keyOf(todayD()); if (t !== today) { today = t; renderAll(false) } armMidnight() }) || (() => {}))
  cleanups.push(ctx.onThemeChange?.((t) => { applyVars(t); if (loaded) renderAll(false); if (layer.classList.contains('show')) paintSheet() }) || (() => {}))

  // ───────────────────────── derived ─────────────────────────
  function derive() {
    const all = [...subs.values()].map((s) => {
      const next = s.paused ? null : nextCharge(s)
      return { s, next, days: next ? dayDiff(today, next) : Infinity, pm: perMonth(s) }
    })
    const active = all.filter((x) => !x.s.paused)
    const month = active.reduce((a, x) => a + x.pm, 0)
    const end30 = keyOf(addDays(parseKey(today), 29))
    let due30 = 0, n30 = 0
    for (const x of active) { const ks = chargesBetween(x.s, today, end30); due30 += ks.length * x.s.amount; n30 += ks.length }
    const byCat = new Map()
    for (const x of active) byCat.set(x.s.cat, (byCat.get(x.s.cat) || 0) + x.pm)
    const cats = [...byCat].map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v)
    return { all, active, month, year: month * 12, due30, n30, cats }
  }
  function sorted(all) {
    const a = [...all]
    if (sort === 'cost') a.sort((x, y) => y.pm - x.pm || x.s.name.localeCompare(y.s.name))
    else if (sort === 'az') a.sort((x, y) => x.s.name.localeCompare(y.s.name, LOC, { sensitivity: 'base' }))
    else a.sort((x, y) => x.days - y.days || y.s.amount - x.s.amount)
    return a
  }
  const cycLabel = (s) => (CYC[s.cycle] || CYC.month).n
  const amtShort = (s) => `${money(s.amount)}<small>/${(CYC[s.cycle] || CYC.month).short}</small>`
  function dueTag(x) {
    if (x.s.paused) return `<span class="tag">${ic(I.pause)}Paused</span>`
    if (x.s.trial && x.next === x.s.anchor && x.days <= 14) return `<span class="tag trial">${ic(I.gift)}Trial ${x.days === 0 ? 'ends today' : x.days === 1 ? 'ends tomorrow' : `· ${x.days}d left`}</span>`
    if (x.days === 0) return '<span class="tag now">Today</span>'
    if (x.days <= 3) return `<span class="tag soon">${x.days === 1 ? 'Tomorrow' : `in ${x.days} days`}</span>`
    return `<span class="tag">${esc(rel(x.days))}</span>`
  }

  // ───────────────────────── render ─────────────────────────
  function renderAll(stagger) {
    if (!loaded) return
    const compact = app.classList.contains('compact')
    const top = scroller.scrollTop
    const D = derive()
    const hasSample = [...subs.values()].some((s) => s.sample)
    const T = parseKey(today)
    let h = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtMonY.format(T))}</div><h1>Subscriptions</h1></div><button class="new" data-act="new" aria-label="Add a subscription">${ic(I.plus)}</button></div>`

    if (!subs.size) {
      h += `<div class="empty"><div class="art"><div class="cc c1"></div><div class="cc c2"></div><div class="bub">${ic(I.renew)}</div></div>
<h2>Every renewal, in one place</h2><p>Add what you pay for and see your monthly and yearly total, plus what renews next.</p>
<button class="cta" data-act="new">${ic(I.plus)}Add a subscription</button><br><button class="lnk" data-act="examples">Try an example</button>
<div class="pops">${POPULAR.slice(0, 6).map((p, i) => `<button class="pop" data-pop="${i}"><span class="mg" style="--pc:${colOf(p[3])}">${esc(mono(p[0]))}</span>${esc(p[0])}</button>`).join('')}</div></div>
<p class="hint">Prices are what you type — stored privately on your account.</p>`
      scroller.innerHTML = h
      lastTotal = null
      return
    }

    // statement card
    const total = per === 'year' ? D.year : D.month
    const nextUp = [...D.active].filter((x) => x.next).sort((a, b) => a.days - b.days || b.s.amount - a.s.amount)[0]
    const stack = D.cats.filter((c) => c.v > 0)
    h += `<div class="stmt">
<div class="st-top"><span class="st-lab">You pay</span><div class="seg" role="tablist"><button data-per="month" class="${per === 'month' ? 'on' : ''}" role="tab" aria-selected="${per === 'month'}">Monthly</button><button data-per="year" class="${per === 'year' ? 'on' : ''}" role="tab" aria-selected="${per === 'year'}">Yearly</button></div></div>
<button class="card-total" data-act="flip" aria-label="Switch between monthly and yearly total"><b data-total></b><span>/${per === 'year' ? 'year' : 'month'}</span></button>
<div class="st-sub">${per === 'year' ? `<em>${esc(money(Math.round(D.month)))}</em> a month` : `<em>${esc(money0(D.year))}</em> a year`} · ${esc(money(Math.round(D.year / 365)))} a day · ${plural(D.active.length, 'plan', 'plans')}</div>
${stack.length ? `<div class="stack" aria-hidden="true">${stack.map((c, i) => `<i style="--pc:${colOf(c.k)};flex:${Math.max(0.02, c.v / Math.max(1, D.month))};animation-delay:${stagger ? i * 50 : 0}ms"></i>`).join('')}</div>` : ''}
${nextUp ? `<div class="st-next"><span class="mg sm" style="--pc:${colOf(nextUp.s.color)}">${esc(mono(nextUp.s.name))}</span><span class="nt"><small>${nextUp.s.trial && nextUp.next === nextUp.s.anchor ? 'Trial ends · first charge' : 'Next charge'}</small><b>${esc(nextUp.s.name)}</b></span><span class="na"><b>${esc(money(nextUp.s.amount))}</b><small>${esc(nextUp.days === 0 ? 'Today' : nextUp.days === 1 ? 'Tomorrow' : `${shortDate(nextUp.next)} · ${nextUp.days}d`)}</small></span></div>` : ''}
</div>`

    if (hasSample && !compact) h += `<div class="banner"><div class="bt">These are examples<small>Edit them, or clear them and add your own.</small></div><button class="ghost" data-act="clear-ex">Clear</button></div>`

    if (!compact) h += renderCal()

    // list
    const list = sorted(D.all)
    const shown = compact ? list.slice(0, 3) : list
    h += `<div class="sec"><span class="stt">All plans<i>${nf.format(subs.size)}</i></span><div class="seg2">${[['next', 'Next'], ['cost', 'Cost'], ['az', 'A–Z']].map(([k, n]) => `<button data-sort="${k}" class="${sort === k ? 'on' : ''}">${n}</button>`).join('')}</div></div>
<div class="list">${shown.map((x, i) => `<button class="row${x.s.paused ? ' paused' : ''}" data-edit="${esc(x.s.id)}" style="animation-delay:${stagger ? Math.min(i, 10) * 35 : 0}ms"><span class="mg" style="--pc:${colOf(x.s.color)}">${esc(mono(x.s.name))}</span>
<span class="rt"><b>${esc(x.s.name)}</b><small>${x.s.sample ? '<span class="tag ex">Example</span> · ' : esc(cycLabel(x.s)) + (x.next ? ' · ' : '')}${x.next ? esc(shortDate(x.next)) : ''}</small></span>
<span class="ra"><b>${amtShort(x.s)}</b>${dueTag(x)}</span></button>`).join('')}</div>`

    if (!compact && D.cats.length) {
      const topSub = [...D.active].sort((a, b) => b.pm - a.pm)[0]
      const share = topSub && D.month ? Math.round((topSub.pm / D.month) * 100) : 0
      h += `<div class="sec secc"><span class="stt">Where it goes</span></div><div class="cats">
${D.cats.map((c, i) => `<div class="crow" style="--pc:${colOf(c.k)}"><span class="cn"><i></i>${esc((CAT[c.k] || CAT.other).n)}</span><span class="cv">${esc(money(Math.round(per === 'year' ? c.v * 12 : c.v)))}<small>${Math.round((c.v / Math.max(1, D.month)) * 100)}%</small></span><span class="cb"><i style="width:${Math.max(2, (c.v / D.cats[0].v) * 100)}%;animation-delay:${stagger ? i * 60 : 0}ms"></i></span></div>`).join('')}
${topSub ? `<div class="insight">Your priciest plan is <b>${esc(topSub.s.name)}</b> — ${share}% of the total, or <b>${esc(money0(topSub.pm * 12))}</b> a year.${D.n30 ? ` Over the next 30 days, <b>${plural(D.n30, 'charge', 'charges')}</b> add up to <b>${esc(money(D.due30))}</b>.` : ''}</div>` : ''}
</div>`
      h += `<div class="foot"><button class="cur" data-act="currency">${ic(I.globe)}Currency · ${esc(CUR)}</button>${hasSample ? '' : '<button class="cur" data-act="new">' + ic(I.plus) + 'Add another</button>'}</div>
<p class="hint">Prices are what you type — stored privately on your account.</p>`
    }
    scroller.innerHTML = h
    scroller.scrollTop = top
    tweenTotal(scroller.querySelector('[data-total]'), Math.round(total))
  }

  function renderCal() {
    const T = parseKey(today)
    const m0 = new Date(T.getFullYear(), T.getMonth() + calOff, 1)
    const first = keyOf(m0), lastD = new Date(m0.getFullYear(), m0.getMonth() + 1, 0), last = keyOf(lastD)
    const map = new Map()
    let sum = 0, cnt = 0, rest = 0, restN = 0
    for (const s of subs.values()) {
      for (const k of chargesBetween(s, first, last)) {
        if (!map.has(k)) map.set(k, [])
        map.get(k).push(s); sum += s.amount; cnt++
        if (k >= today) { rest += s.amount; restN++ }
      }
    }
    const lead = m0.getDay()
    let cells = ''
    for (let i = 0; i < lead; i++) cells += '<button class="cday out" tabindex="-1" aria-hidden="true"></button>'
    for (let d = 1; d <= lastD.getDate(); d++) {
      const k = keyOf(new Date(m0.getFullYear(), m0.getMonth(), d))
      const on = map.get(k) || []
      const cls = ['cday', k < today ? 'past' : '', k === today ? 'today' : '', k === selDay ? 'sel' : ''].filter(Boolean).join(' ')
      const dots = on.slice(0, on.length > 2 ? 1 : 2).map((s) => `<span class="dot" style="--pc:${colOf(s.color)}">${esc(mono(s.name)[0])}</span>`).join('') + (on.length > 2 ? `<span class="more">+${on.length - 1}</span>` : '')
      cells += `<button class="${cls}" data-day="${k}" aria-label="${esc(fmtWMD.format(parseKey(k)))}${on.length ? ', ' + plural(on.length, 'charge', 'charges') : ''}">${d}<span class="dots">${dots}</span></button>`
    }
    let foot
    if (selDay && selDay >= first && selDay <= last) {
      const on = map.get(selDay) || []
      foot = `<div class="cal-f"><span style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><b>${esc(fmtWMD.format(parseKey(selDay)))}</b></span><span style="flex:none">${on.length ? `<b>${esc(money(on.reduce((a, s) => a + s.amount, 0)))}</b>` : 'No charges'}</span></div>`
      if (on.length) foot += `<div class="dlist">${on.map((s) => `<div class="dl"><span class="mg sm" style="--pc:${colOf(s.color)}">${esc(mono(s.name))}</span><span class="dn">${esc(s.name)}<small>${esc(cycLabel(s))}${s.trial && nextCharge(s, first) === selDay ? ' · first charge after trial' : ''}</small></span><span class="da">${esc(money(s.amount))}</span></div>`).join('')}</div>`
    } else {
      const label = calOff === 0 ? `<b>${esc(money(rest))}</b> left this month` : `<b>${esc(money(sum))}</b> due in ${esc(fmtMonth.format(m0))}`
      foot = `<div class="cal-f"><span style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${label}</span><span style="flex:none">${plural(calOff === 0 ? restN : cnt, 'charge', 'charges')}</span></div>`
    }
    const dow = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => `<span>${d}</span>`).join('')
    return `<div class="cal"><div class="cal-h"><b>${esc(fmtMonth.format(m0))}${m0.getFullYear() !== T.getFullYear() ? ' ' + m0.getFullYear() : ''}<small>${esc(money(sum))} total</small></b>
<button class="navb" data-cal="-1" aria-label="Previous month" ${calOff <= -1 ? 'disabled' : ''}>${ic(I.l)}</button><button class="navb" data-cal="1" aria-label="Next month" ${calOff >= 11 ? 'disabled' : ''}>${ic(I.r)}</button></div>
<div class="dow">${dow}</div><div class="days">${cells}</div>${foot}</div>`
  }

  // ───────────────────────── actions ─────────────────────────
  function addSub(base) {
    const s = sanitize({ id: uid(), created: Date.now(), trial: false, paused: false, ...base, sample: false })
    if (!s) return null
    subs.set(s.id, s)
    put(s)
    renderAll(false)
    const r = scroller.querySelector(`[data-edit="${CSS.escape(s.id)}"]`)
    if (r) { r.scrollIntoView?.({ block: 'center', behavior: reduced ? 'auto' : 'smooth' }); r.animate?.([{ background: 'var(--ac-soft)' }, { background: 'var(--sf)' }], { duration: 1200, easing: 'ease-out' }) }
    return s
  }
  function removeSub(s, from) {
    subs.delete(s.id); del(s.id)
    renderAll(false)
    const yr = Math.round(s.amount * (CYC[s.cycle] || CYC.month).perMonth * 12)
    if (!s.paused && !s.sample && from) coins(from.x, from.y)
    toast(s.paused || !yr ? `Removed ${s.name.length > 24 ? s.name.slice(0, 23) + '…' : s.name}` : `${money0(yr)} a year back in your pocket`, () => { subs.set(s.id, s); put(s); renderAll(false) })
  }
  function clearExamples() {
    const gone = [...subs.values()].filter((s) => s.sample)
    for (const s of gone) { subs.delete(s.id); del(s.id) }
    selDay = null
    renderAll(true)
    toast(`Cleared ${plural(gone.length, 'example', 'examples')}`, () => { for (const s of gone) { subs.set(s.id, s); put(s) } renderAll(false) })
  }
  function addExamples() { for (const s of samples()) { subs.set(s.id, s); put(s) } renderAll(true) }
  function popularDraft(i) {
    const p = POPULAR[i]; if (!p) return null
    const amount = Math.round((p[1] / 100) * unit())
    return { name: p[0], amount, cycle: p[2], cat: p[3], color: p[3], anchor: keyOf(addDays(parseKey(today), p[2] === 'year' ? 30 : 7)), trial: false, paused: false }
  }

  scroller.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return
    const act = b.dataset.act
    if (act === 'retry') { scroller.innerHTML = '<div class="sk" style="height:236px;margin-top:60px;border-radius:26px"></div>'; load(); return }
    if (act === 'new') { openSheet(null); return }
    if (act === 'examples') { addExamples(); return }
    if (act === 'clear-ex') { clearExamples(); return }
    if (act === 'currency') { openCurrency(); return }
    if (act === 'flip' || b.dataset.per) {
      const nv = b.dataset.per || (per === 'month' ? 'year' : 'month')
      if (nv === per && !act) return
      per = nv; save({ per })
      renderAll(false)
      const ct = scroller.querySelector('.card-total'); if (ct) { ct.classList.remove('flip'); void ct.offsetWidth; ct.classList.add('flip') }
      return
    }
    if (b.dataset.sort) { sort = b.dataset.sort; save({ sort }); renderAll(true); return }
    if (b.dataset.cal) { calOff = Math.max(-1, Math.min(11, calOff + Number(b.dataset.cal))); selDay = null; renderAll(false); return }
    if (b.dataset.day) { selDay = selDay === b.dataset.day ? null : b.dataset.day; renderAll(false); return }
    if (b.dataset.pop) { const d = popularDraft(Number(b.dataset.pop)); if (d) openSheet(null, d); return }
    if (b.dataset.edit) openSheet(b.dataset.edit)
  })

  // ───────────────────────── sheet (new / edit / currency) ─────────────────────────
  let draft = null, editId = null, closeT = 0, mode = 'sub'
  // a currency without decimals still keeps cents typed earlier, so editing never silently rounds them
  const amountInput = (c) => { if (!c) return ''; const v = c / unit(); return DIGITS || !Number.isInteger(v) ? v.toFixed(Math.max(DIGITS, Number.isInteger(v) ? 0 : 2)) : String(v) }
  const parseAmount = (s) => {
    const t = String(s || '').replace(/[^\d.,]/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.')
    const n = parseFloat(t)
    return Number.isFinite(n) && n >= 0 ? Math.round(n * unit()) : null
  }
  function showLayer() {
    clearTimeout(closeT)
    layer.classList.add('show')
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
  }
  function openSheet(id, preset) {
    const s = id ? subs.get(id) : null
    if (id && !s) return
    mode = 'sub'
    editId = id
    draft = s ? { ...s, anchor: s.paused ? s.anchor : nextCharge(s), _orig: s.paused ? s.anchor : nextCharge(s), _amt: amountInput(s.amount) }
      : { name: '', amount: 0, cycle: 'month', cat: 'video', color: 'video', anchor: keyOf(addDays(parseKey(today), 7)), trial: false, paused: false, ...(preset || {}) }
    if (!s) draft._amt = amountInput(draft.amount)
    paintSheet(true)
    showLayer()
    if (!s && !preset) setTimeout(() => { try { sbody.querySelector('[data-f=name]')?.focus({ preventScroll: true }) } catch {} }, 360)
  }
  function openCurrency() { mode = 'cur'; draft = {}; editId = null; paintSheet(true); showLayer() }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    try { document.activeElement?.blur?.() } catch {}
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; draft = null; editId = null }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))

  function paintPreview() {
    const pv = sbody.querySelector('.prev'); if (!pv || !draft) return
    const amt = parseAmount(draft._amt) ?? 0
    const c = CYC[draft.cycle] || CYC.month
    const mg = pv.querySelector('.mg')
    mg.style.setProperty('--pc', colOf(draft.color)); mg.textContent = mono(draft.name || '?')
    pv.querySelector('.pv b').textContent = draft.name.trim() || 'Your subscription'
    const nk = validKey(draft.anchor) ? nextCharge({ ...draft, anchor: draft.anchor }) : null
    pv.querySelector('.pv small').textContent = nk ? `${c.n} · ${draft.trial ? 'first charge' : 'next'} ${shortDate(nk)}` : `${c.n} · pick a date`
    pv.querySelector('.pa b').textContent = money(amt)
    pv.querySelector('.pa small').textContent = draft.cycle === 'year' ? `${money(Math.round(amt / 12))}/mo` : `${money0(amt * c.perMonth * 12)}/yr`
    const sv = sbody.querySelector('.save'); if (sv) sv.disabled = !draft.name.trim() || parseAmount(draft._amt) === null || !validKey(draft.anchor)
  }
  function paintSheet(fresh) {
    if (!draft) return
    if (mode === 'cur') {
      sbody.innerHTML = `<div class="shd"><b>Currency</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="curs">${CURRENCIES.map((k) => { let sym = k; try { sym = new Intl.NumberFormat(LOC, { style: 'currency', currency: k }).formatToParts(1).find((p) => p.type === 'currency')?.value || k } catch {} return `<button data-cur="${k}" class="${k === CUR ? 'on' : ''}">${k}${sym !== k ? `<span>${esc(sym)}</span>` : ''}</button>` }).join('')}</div>
<p class="note" style="margin:14px 2px 6px">Changes the symbol only — amounts stay as you typed them.</p>`
      if (fresh) sbody.scrollTop = 0
      return
    }
    const T = parseKey(today)
    const qd = [['Today', today], ['Tomorrow', keyOf(addDays(T, 1))], ['In a week', keyOf(addDays(T, 7))], ['1st of next month', keyOf(new Date(T.getFullYear(), T.getMonth() + 1, 1))], ['In a month', addMonthsKey(today, 1)]]
    sbody.innerHTML = `
<div class="shd"><b>${editId ? 'Edit subscription' : 'New subscription'}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="prev"><span class="mg"></span><span class="pv"><b></b><small></small></span><span class="pa"><b></b><small></small></span></div>
${editId ? '' : `<span class="lbl">Popular<em>typical US prices — adjust to yours</em></span><div class="hs">${POPULAR.map((p, i) => `<button class="pop" data-pop="${i}"><span class="mg" style="--pc:${colOf(p[3])}">${esc(mono(p[0]))}</span>${esc(p[0])}</button>`).join('')}</div>`}
<label class="lbl" for="sb-name">Name</label>
<input id="sb-name" class="fld" data-f="name" type="text" inputmode="text" enterkeyhint="next" maxlength="60" autocomplete="off" autocapitalize="words" placeholder="Netflix, gym, phone plan…" value="${esc(draft.name)}">
<label class="lbl" for="sb-amt">Price</label>
<div class="amt" style="--pl:${14 + SYM.length * 11 + 6}px"><span>${esc(SYM)}</span><input id="sb-amt" class="fld" data-f="amt" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" placeholder="${DIGITS ? '0.00' : '0'}" value="${esc(draft._amt)}"></div>
<span class="lbl">Billed</span>
<div class="cyc">${CYCLES.map((c) => `<button data-cyc="${c.k}" class="${c.k === draft.cycle ? 'on' : ''}">${c.n}</button>`).join('')}</div>
<label class="lbl" for="sb-date">${draft.trial ? 'First charge (trial ends)' : 'Next charge'}</label>
<input id="sb-date" class="fld" data-f="date" type="date" value="${esc(draft.anchor)}">
<div class="hs" style="margin-top:8px">${qd.map(([l, k]) => `<button class="chip" data-qd="${k}">${l}</button>`).join('')}</div>
<div class="tgl" style="margin-top:6px"><div class="tg">Free trial<small>Flagged here before the first charge</small></div><button class="sw${draft.trial ? ' on' : ''}" data-s="trial" role="switch" aria-checked="${draft.trial}" aria-label="Free trial"></button></div>
${editId ? `<div class="tgl"><div class="tg">Paused<small>Keep it here, leave it out of the totals</small></div><button class="sw${draft.paused ? ' on' : ''}" data-s="paused" role="switch" aria-checked="${draft.paused}" aria-label="Paused"></button></div>` : ''}
<span class="lbl">Category</span>
<div class="wrap">${CATS.map((c) => `<button class="chip${c.k === draft.cat ? ' on' : ''}" data-cat="${c.k}" style="--pc:${c.c}"><i></i>${esc(c.n)}</button>`).join('')}</div>
<span class="lbl">Color</span>
<div class="sws">${CATS.map((c) => `<button class="swc${c.k === draft.color ? ' on' : ''}" data-col="${c.k}" style="--pc:${c.c}" aria-label="${esc(c.n)} color"></button>`).join('')}</div>
<div class="serr"></div>
<div class="sact">${editId ? `<button class="del" data-s="delete">${ic(I.trash)}Remove</button>` : ''}<button class="save" data-s="save">${editId ? 'Save' : 'Add subscription'}</button></div>`
    if (fresh) sbody.scrollTop = 0
    paintPreview()
  }
  sbody.addEventListener('input', (e) => {
    const f = e.target.dataset?.f; if (!f || !draft) return
    if (f === 'name') draft.name = e.target.value
    if (f === 'amt') draft._amt = e.target.value
    if (f === 'date') draft.anchor = e.target.value
    sbody.querySelector('.serr').textContent = ''
    paintPreview()
  })
  sbody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    const f = e.target.dataset?.f
    if (f === 'name') { e.preventDefault(); sbody.querySelector('[data-f=amt]')?.focus() }
    else if (f === 'amt') { e.preventDefault(); e.target.blur() }
  })
  sbody.addEventListener('click', (e) => {
    if (!draft) return
    const b = e.target.closest('button'); if (!b) return
    if (b.dataset.s === 'close') { closeSheet(); return }
    if (b.dataset.cur) {
      setCurrency(b.dataset.cur); save({ currency: CUR }); lastTotal = null
      sbody.querySelectorAll('.curs button').forEach((x) => x.classList.toggle('on', x === b))
      renderAll(false); setTimeout(closeSheet, 180); return
    }
    if (b.dataset.pop) {
      const d = popularDraft(Number(b.dataset.pop)); if (!d) return
      Object.assign(draft, d, { _amt: amountInput(d.amount) })
      const top = sbody.scrollTop; paintSheet(); sbody.scrollTop = top; return
    }
    if (b.dataset.cyc) { draft.cycle = b.dataset.cyc; sbody.querySelectorAll('.cyc button').forEach((x) => x.classList.toggle('on', x === b)); paintPreview(); return }
    if (b.dataset.qd) { draft.anchor = b.dataset.qd; const d = sbody.querySelector('[data-f=date]'); if (d) d.value = draft.anchor; paintPreview(); return }
    if (b.dataset.cat) {
      const followColour = draft.color === draft.cat
      draft.cat = b.dataset.cat
      if (followColour) draft.color = draft.cat
      sbody.querySelectorAll('[data-cat]').forEach((x) => x.classList.toggle('on', x === b))
      sbody.querySelectorAll('.swc').forEach((x) => x.classList.toggle('on', x.dataset.col === draft.color))
      paintPreview(); return
    }
    if (b.dataset.col) { draft.color = b.dataset.col; sbody.querySelectorAll('.swc').forEach((x) => x.classList.toggle('on', x === b)); paintPreview(); return }
    const s = b.dataset.s
    if (s === 'trial' || s === 'paused') {
      draft[s] = !draft[s]; b.classList.toggle('on', draft[s]); b.setAttribute('aria-checked', String(draft[s]))
      if (s === 'trial') { const l = sbody.querySelector('label[for=sb-date]'); if (l) l.textContent = draft.trial ? 'First charge (trial ends)' : 'Next charge' }
      paintPreview(); return
    }
    if (s === 'delete' && editId) {
      const old = subs.get(editId); if (!old) { closeSheet(); return }
      const a = app.getBoundingClientRect(), r = b.getBoundingClientRect()
      closeSheet()
      removeSub(old, { x: r.left - a.left + r.width / 2, y: r.top - a.top })
      return
    }
    if (s === 'save') {
      const name = draft.name.trim(), amount = parseAmount(draft._amt)
      const err = sbody.querySelector('.serr')
      if (!name) { err.textContent = 'Give it a name first.'; return }
      if (amount === null) { err.textContent = 'Enter a price, like 9.99.'; return }
      if (!validKey(draft.anchor)) { err.textContent = 'Pick the next charge date.'; return }
      const { _amt, _orig, ...rest } = draft
      if (editId) {
        const old = subs.get(editId)
        if (old) {
          // keep the original anchor when the date was left alone, so month-end clamping stays right
          const anchor = draft.anchor === _orig && old.cycle === draft.cycle ? old.anchor : draft.anchor
          const changed = old.name !== name || old.amount !== amount || old.cycle !== draft.cycle || anchor !== old.anchor
          const ns = sanitize({ ...old, ...rest, name, amount, anchor, sample: changed ? false : old.sample })
          if (ns) { subs.set(ns.id, ns); put(ns) }
        }
        closeSheet(); renderAll(false)
      } else {
        closeSheet()
        setTimeout(() => { const ns = addSub({ ...rest, name, amount }); if (ns) toast(`${ns.name} added · ${money0(perMonth(ns) * 12)} a year`) }, 120)
      }
    }
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to top
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const start = (e) => {
      if (e.target.closest('input,.hs')) return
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
