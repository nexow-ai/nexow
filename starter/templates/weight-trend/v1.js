// nexow:mobile-ready
// Weight Trend — daily weigh-ins smoothed into a trend line, so water and food swings stop
// hiding the real direction. Log on a sliding scale tape, read the trend on a gauge from your
// starting weight to your goal, and scrub the chart: raw weigh-ins as dots, the smoothed trend
// as a line, and a thin "sinker / floater" stroke showing how far each day sat from the trend.
//
// TREND: an exponentially smoothed moving average (10 % per day, the Hacker's Diet method),
//   gap-aware: after n missed days the new weigh-in pulls with weight 1 − 0.9ⁿ.
//   Weekly rate = least-squares slope of the trend over the last 21 days × 7.
//
// STORAGE (ctx.store — one key per day, so two devices never clobber each other)
//   w:<YYYY-MM-DD> -> { d: local date, kg: weight in kilograms (3 decimals, so 0.1 lb or
//                      0.1 kg round-trips exactly), at: ms of the last edit }
//   settings       -> { unit: 'lb' | 'kg', goal: kilograms | null }
//   meta           -> { seeded: true, examples: boolean }
// The example weigh-ins are never written as records: they are generated on the device
// (relative to today) while meta.examples is on, so clearing them is one write, not 60
// deletes and 60 tombstones. A real weigh-in always wins over an example on the same day.
// ctx.state keeps UI prefs only: range ('30' | '90' | '365' | 'all'), all (history expanded).
// Nothing touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('wtw')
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
  let PAL = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: lagoon cyan for the trend, a warm coral for "above the trend".
    const ac = dark ? '#3fd3ea' : '#0789a6'
    const ac2 = dark ? '#7ce8c9' : '#11a889'
    const hot = dark ? '#ff8f73' : '#e2563a'
    const bg = dark ? mix(bg0, '#06181d', 0.55) : mix(bg0, '#e3f1f3', 0.7)
    const sf = dark ? mix(bg, '#ffffff', 0.055) : '#ffffff'
    PAL = { ac, ac2, hot, tx, bg, sf, good: dark ? '#5ee0a8' : '#0f9467', mu: mix(tx, bg, 0.4), hair: dark ? mix(bg, tx, 0.14) : mix('#ffffff', '#0b3540', 0.1), grid: dark ? mix(bg, tx, 0.09) : mix('#ffffff', '#0b3540', 0.07) }
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.07),
      '--tx': tx,
      '--mu': PAL.mu,
      '--hair': PAL.hair,
      '--ac': ac,
      '--ac2': ac2,
      '--hot': hot,
      '--ac-soft': dark ? mix(bg, ac, 0.18) : mix('#ffffff', ac, 0.11),
      '--ac-ink': dark ? '#04232b' : '#ffffff',
      '--good': dark ? '#5ee0a8' : '#0f9467',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(6,50,62,.05), 0 8px 26px rgba(6,50,62,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(4,30,38,.32)',
      '--grad': `linear-gradient(90deg,${ac},${ac2})`
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const LB = 0.45359237
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y || 2000, (m || 1) - 1, d || 1) }
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || '')) && !isNaN(parseKey(k))
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayKey = () => keyOf(new Date())
  const shiftKey = (k, n) => keyOf(addDays(parseKey(k), n))
  const dayDiff = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 864e5)
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtMonD = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtMon = new Intl.DateTimeFormat(LOC, { month: 'short' })
  const fmtMonY = new Intl.DateTimeFormat(LOC, { month: 'long', year: 'numeric' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const nf1 = new Intl.NumberFormat(LOC, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const nf0 = new Intl.NumberFormat(LOC)
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const r1 = (v) => Math.round(v * 10) / 10
  let unit = 'lb'
  const toU = (kg) => (unit === 'lb' ? kg / LB : kg)
  const fromU = (x) => Math.round((unit === 'lb' ? x * LB : x) * 1000) / 1000
  const fmtW = (kg) => nf1.format(r1(toU(kg)))
  const fmtD = (kgDelta, plus = true) => { const v = r1(toU(kgDelta)); if (Math.abs(v) < 0.05) return '±0.0'; return (v > 0 ? (plus ? '+' : '') : '−') + nf1.format(Math.abs(v)) }
  const RANGE = () => (unit === 'lb' ? [50, 550] : [25, 250])
  const dayLabel = (k) => { const n = dayDiff(k, today); return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : fmtMed.format(parseKey(k)) }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    flat: '<path d="M5 12h14M14 7l5 5-5 5"/>',
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    scale: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><path d="M8.5 9.5a5 5 0 0 1 7 0M12 9.5l1.4-2"/>',
    cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="3.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    wave: '<path d="M3 14c3-6 5 2 8-3s5-4 10-1"/>',
    chev: '<path d="M8 10l4 4 4-4"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>'
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'wt-app'
  app.innerHTML = `
<style>
#root.wtw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.wtw>#wt-app{overflow:hidden!important;min-height:0}
#wt-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#wt-app *{box-sizing:border-box}
#root #wt-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s}
#root #wt-app svg{max-height:none!important;max-width:none!important}
#root #wt-app h1,#root #wt-app h2,#root #wt-app h3,#root #wt-app p,#root #wt-app label{overflow-wrap:normal}
#root #wt-app :is(.new,.pill,.cta,.seg button,.chip,.nb,.save,.del,.iconbtn,.row,.more,.ghost,.gauge-card,.st):active{transform:scale(.965)}
#wt-app .ic{width:20px;height:20px;flex:none}
#wt-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#wt-app .hd{display:flex;align-items:flex-end;gap:10px;padding:4px 2px 0}
#wt-app .hd .t{flex:1;min-width:0}
#wt-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden}
#wt-app .eyebrow .ic{width:15px;height:15px}
#wt-app .eyebrow .tag{padding:2px 7px;border-radius:7px;background:var(--ac-soft);font-size:11.5px;letter-spacing:.05em}
#wt-app h1{margin:2px 0 0;font-size:clamp(23px,7.2vw,29px);line-height:1.08;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .seg{display:flex;padding:3px;border-radius:14px;background:var(--sf2);flex:none}
#root #wt-app .seg button{height:32px;min-width:38px;padding:0 10px;border-radius:11px;font-size:13.5px;font-weight:750;color:var(--mu)}
#root #wt-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(4,40,50,.14)}
#root #wt-app .new{width:48px;height:48px;border-radius:24px;flex:none;display:grid;place-items:center;background:var(--ac);color:var(--ac-ink);box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 40%,transparent);margin-bottom:0}
#wt-app .new .ic{width:24px;height:24px}
/* banner + nudge */
#wt-app .banner{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);color:var(--tx);font-size:13.5px;font-weight:600;animation:wt-in .45s both}
#wt-app .banner span{flex:1;min-width:0;line-height:1.3}
#root #wt-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none;box-shadow:var(--shadow)}
#wt-app .nudge{display:flex;align-items:center;gap:12px;margin-top:12px;padding:12px 12px 12px 14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:wt-in .45s both}
#wt-app .nudge .ico{width:38px;height:38px;border-radius:13px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac);flex:none}
#wt-app .nudge .tx{flex:1;min-width:0}
#wt-app .nudge b{display:block;font-size:15px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .nudge small{display:block;margin-top:1px;font-size:12.5px;line-height:1.3;color:var(--mu);font-weight:550;text-wrap:balance}
#root #wt-app .pill{height:40px;padding:0 16px;border-radius:20px;background:var(--ac);color:var(--ac-ink);font-weight:750;font-size:14px;flex:none}
/* gauge hero */
#root #wt-app .gauge-card{position:relative;display:block;width:100%;margin-top:14px;padding:14px 16px 14px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;overflow:hidden;animation:wt-in .5s both}
#wt-app .gauge-card::before{content:"";position:absolute;left:50%;top:-120px;width:340px;height:260px;transform:translateX(-50%);border-radius:50%;background:radial-gradient(closest-side,color-mix(in srgb,var(--ac) 16%,transparent),transparent);pointer-events:none}
#wt-app .gwrap{position:relative;width:min(300px,100%);margin:0 auto}
#wt-app .gauge{display:block;width:100%;height:auto;overflow:visible}
#wt-app .gauge .needle{transform-origin:150px 132px;transition:transform 1s cubic-bezier(.25,1.35,.4,1)}
#wt-app .gauge .fill{transition:stroke-dashoffset 1s cubic-bezier(.2,.8,.2,1)}
#wt-app .gmid{position:absolute;left:0;right:0;bottom:4px;display:flex;flex-direction:column;align-items:center}
#wt-app .gmid .k{font-size:11.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--mu)}
#wt-app .gmid .v{display:flex;align-items:baseline;gap:4px;margin-top:1px;font-weight:850;letter-spacing:-.045em;line-height:1;white-space:nowrap}
#wt-app .gmid .v b{font-size:clamp(46px,14vw,58px)}
#wt-app .gmid .v em{font-style:normal;font-size:20px;font-weight:750;color:var(--mu);letter-spacing:0}
#wt-app .gends{display:flex;justify-content:space-between;gap:10px;margin:2px 4px 0;font-size:12px;font-weight:650;color:var(--mu);white-space:nowrap}
#wt-app .gends b{display:block;font-size:14px;color:var(--tx);font-weight:800}
#wt-app .gends .r{text-align:right}
#wt-app .gends .r b{color:var(--ac)}
#wt-app .rate{display:inline-flex;align-items:center;gap:6px;height:30px;margin-top:10px;padding:0 12px;border-radius:15px;font-size:13.5px;font-weight:750;white-space:nowrap;background:var(--sf2);color:var(--tx)}
#wt-app .rate .ic{width:16px;height:16px}
#wt-app .rate.good{background:color-mix(in srgb,var(--good) 14%,transparent);color:var(--good)}
#wt-app .rate.bad{background:color-mix(in srgb,var(--hot) 14%,transparent);color:var(--hot)}
#wt-app .gsub{margin-top:8px;font-size:13px;line-height:1.4;font-weight:600;color:var(--mu);text-wrap:balance}
#wt-app .gsub span{white-space:nowrap}
#wt-app .gsub b{color:var(--tx);font-weight:750}
/* empty */
#wt-app .empty{position:relative;margin-top:14px;padding:22px 20px 20px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;text-align:center;animation:wt-in .5s both}
#wt-app .empty .art{display:block;width:150px;height:auto;margin:2px auto 8px}
#wt-app .empty h2{margin:0;font-size:22px;font-weight:800;letter-spacing:-.015em}
#wt-app .empty p{margin:6px auto 0;max-width:300px;font-size:14px;line-height:1.42;color:var(--mu)}
#wt-app .empty .acts{display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap}
#root #wt-app .cta{height:46px;padding:0 20px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:15px}
#root #wt-app .cta.alt{background:var(--sf2);color:var(--ac)}
/* cards */
#wt-app .card{margin-top:14px;padding:14px 14px 10px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:wt-in .5s both}
#wt-app .ch{display:flex;align-items:center;gap:10px}
#wt-app .ch h3{flex:1;min-width:0;margin:0;font-size:17px;font-weight:800;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #wt-app .ch .seg button{height:30px;min-width:0;padding:0 9px;font-size:12.5px}
#wt-app .chartbox{position:relative;margin-top:10px;height:212px;touch-action:pan-y}
#wt-app .chartbox svg{display:block;width:100%;height:212px;overflow:visible}
#wt-app .chartbox .msg{position:absolute;inset:0;display:grid;place-items:center;text-align:center;color:var(--mu);font-size:14px;font-weight:600;padding:0 30px}
#wt-app .tline{stroke-dasharray:1;stroke-dashoffset:0}
#wt-app .anim .tline{animation:wt-draw 1.1s cubic-bezier(.3,.7,.2,1) both}
#wt-app .anim .tarea{animation:wt-fade .9s .35s both}
#wt-app .anim .dots{animation:wt-fade .6s .1s both}
#wt-app .tip{position:absolute;top:-6px;z-index:3;padding:6px 10px;border-radius:12px;background:var(--tx);color:var(--sf);font-size:12.5px;font-weight:650;line-height:1.25;white-space:nowrap;pointer-events:none;opacity:0;transform:translateY(4px);transition:opacity .15s,transform .15s;box-shadow:0 6px 18px rgba(0,0,0,.18)}
#wt-app .tip.on{opacity:1;transform:none}
#wt-app .tip b{font-weight:800}
#wt-app .tip small{display:block;opacity:.7;font-size:11.5px;font-weight:650}
#wt-app .legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:4px;font-size:12px;color:var(--mu);font-weight:600}
#wt-app .legend span{display:flex;align-items:center;gap:6px;white-space:nowrap}
#wt-app .legend i{width:16px;height:3px;border-radius:2px;background:var(--grad)}
#wt-app .legend i.dt{width:8px;height:8px;border-radius:50%;background:var(--sf);border:2px solid var(--mu)}
#wt-app .legend i.gl{height:0;border-top:2px dashed var(--good);background:none;border-radius:0}
#wt-app .legend i.sk2{width:3px;height:12px;background:linear-gradient(var(--hot) 50%,var(--ac) 50%)}
#wt-app .stats{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}
#root #wt-app .st{display:block;text-align:left;padding:13px 14px 12px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0;animation:wt-in .5s both;white-space:normal}
#wt-app .st .k{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden}
#wt-app .st .k .ic{width:15px;height:15px}
#wt-app .st .v{display:block;margin-top:6px;font-size:24px;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .st .v em{font-style:normal;font-size:14px;font-weight:700;color:var(--mu);margin-left:3px;letter-spacing:0}
#wt-app .st .s{display:block;margin-top:2px;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .st .s.g{color:var(--good)}
#wt-app .st .s.b{color:var(--hot)}
#wt-app .st .bar{display:block;height:6px;margin-top:8px;border-radius:3px;background:var(--sf2);overflow:hidden}
#wt-app .st .bar i{display:block;height:100%;border-radius:3px;background:var(--grad);transform-origin:left;animation:wt-bar .9s cubic-bezier(.2,.8,.2,1) both}
#wt-app .wk{display:flex;gap:3px;margin-top:9px}
#wt-app .wk i{flex:1;height:6px;border-radius:3px;background:var(--sf2)}
#wt-app .wk i.on{background:var(--ac)}
/* history */
#wt-app .sec{display:flex;align-items:baseline;gap:8px;margin:22px 4px 6px}
#wt-app .sec h3{flex:1;margin:0;font-size:19px;font-weight:800;letter-spacing:-.015em}
#wt-app .sec small{font-size:13px;color:var(--mu);font-weight:600}
#wt-app .list{border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:wt-in .5s both}
#wt-app .mo{padding:10px 14px 4px;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);border-top:1px solid var(--hair)}
#wt-app .mo:first-child{border-top:0}
#root #wt-app .row{display:flex;align-items:center;gap:12px;width:100%;min-height:58px;padding:8px 14px;text-align:left}
#root #wt-app .row+.row{border-top:1px solid var(--hair)}
#wt-app .row .dt{width:44px;flex:none;line-height:1.15}
#wt-app .row .dt b{display:block;font-size:17px;font-weight:800}
#wt-app .row .dt small{display:block;font-size:12px;color:var(--mu);font-weight:650}
#wt-app .row .mid{flex:1;min-width:0}
#wt-app .row .dev{position:relative;display:block;height:8px;border-radius:4px;background:var(--sf2)}
#wt-app .row .dev u{position:absolute;left:50%;top:-3px;bottom:-3px;width:2px;margin-left:-1px;border-radius:1px;background:var(--mu);opacity:.5}
#wt-app .row .dev i{position:absolute;top:0;bottom:0;border-radius:4px}
#wt-app .row .dev i.lo{background:var(--ac)}
#wt-app .row .dev i.hi{background:var(--hot)}
#wt-app .row .cap{display:block;margin-top:5px;font-size:12px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .row .wv{flex:none;text-align:right;line-height:1.15}
#wt-app .row .wv b{display:block;font-size:17px;font-weight:800;white-space:nowrap}
#wt-app .row .wv small{display:block;font-size:12px;color:var(--mu);font-weight:650;white-space:nowrap}
#wt-app .row .ex{display:inline-block;padding:0 5px;border-radius:5px;background:var(--ac-soft);color:var(--ac);font-size:10px;font-weight:800;letter-spacing:.04em}
#root #wt-app .more{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:48px;border-top:1px solid var(--hair);color:var(--ac);font-weight:750;font-size:14px}
#wt-app .more .ic{width:18px;height:18px;transition:transform .2s}
#wt-app .more.up .ic{transform:rotate(180deg)}
#wt-app .note{margin:14px 6px 0;font-size:12px;color:var(--mu);text-align:center;line-height:1.45}
/* skeleton + error */
#wt-app .sk{background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:wt-sh 1.3s linear infinite}
#wt-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#wt-app .err b{display:block;font-size:18px;font-weight:800}
#wt-app .err p{margin:6px 0 16px;color:var(--mu);font-size:14px}
#root #wt-app .err button{height:46px;padding:0 24px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:800}
/* sheet */
#wt-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important}
#wt-app .layer.show{display:block}
#wt-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#wt-app .layer.open .scrim{opacity:1}
#wt-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:94%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--sf);box-shadow:0 -10px 40px rgba(2,24,30,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);max-width:none!important}
#wt-app .layer.open .panel{transform:translateY(0)}
#wt-app .panel.drag{transition:none}
#wt-app .grab{display:grid;place-items:center;height:22px;flex:none;cursor:grab;touch-action:none}
#wt-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#wt-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 18px max(16px,env(safe-area-inset-bottom))}
#wt-app .shd{display:flex;align-items:center;gap:10px;padding:2px 0 6px}
#wt-app .shd b{flex:1;font-size:20px;font-weight:800;letter-spacing:-.015em}
#root #wt-app .iconbtn{width:40px;height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none}
#wt-app .lbl{display:block;margin:10px 2px 7px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#root #wt-app .chips{max-width:none!important;display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:0 -18px;padding:0 18px 2px;touch-action:pan-x}
#wt-app .chips::-webkit-scrollbar{display:none}
#root #wt-app .chip{position:relative;flex:none;width:52px;height:58px;border-radius:17px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1}
#wt-app .chip small{font-size:11.5px;font-weight:700;color:var(--mu)}
#wt-app .chip b{font-size:18px;font-weight:800}
#wt-app .chip.has::after{content:"";position:absolute;bottom:6px;width:5px;height:5px;border-radius:50%;background:var(--ac)}
#root #wt-app .chip.on{background:var(--ac);color:var(--ac-ink)}
#wt-app .chip.on small{color:inherit;opacity:.85}
#wt-app .chip.on.has::after{background:var(--ac-ink)}
#wt-app .readout{display:flex;align-items:baseline;justify-content:center;gap:6px;margin-top:14px}
#root #wt-app .readout input{width:5.2ch;max-width:none!important;min-height:0;padding:0;border:0;outline:0;background:none;color:var(--tx);font:inherit;font-size:60px!important;font-weight:850;letter-spacing:-.045em;line-height:1;text-align:center;font-variant-numeric:tabular-nums;-webkit-user-select:text;user-select:text;caret-color:var(--ac)}
#wt-app .readout em{font-style:normal;font-size:22px;font-weight:750;color:var(--mu)}
#wt-app .rdelta{min-height:20px;margin-top:4px;text-align:center;font-size:13.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .rdelta b{font-weight:800}
#wt-app .rdelta .g{color:var(--good)}
#wt-app .rdelta .b{color:var(--hot)}
#root #wt-app .tape{position:relative;height:84px;margin:12px -18px 0;max-width:none!important;touch-action:none;cursor:grab;-webkit-mask-image:linear-gradient(90deg,transparent,#000 18%,#000 82%,transparent);mask-image:linear-gradient(90deg,transparent,#000 18%,#000 82%,transparent)}
#root #wt-app .tape canvas{display:block;width:100%!important;height:84px!important;max-width:none!important;max-height:none!important}
#wt-app .tape .needle{position:absolute;left:50%;top:3px;width:4px;height:44px;margin-left:-2px;border-radius:2px;background:var(--ac);box-shadow:0 0 0 3px color-mix(in srgb,var(--ac) 20%,transparent);pointer-events:none}
#wt-app .nudges{display:flex;justify-content:center;gap:10px;margin-top:6px}
#root #wt-app .nb{height:44px;min-width:76px;padding:0 14px;border-radius:15px;background:var(--sf2);color:var(--tx);display:flex;align-items:center;justify-content:center;gap:4px;font-weight:750;font-size:14.5px}
#wt-app .nb .ic{width:16px;height:16px}
#wt-app .shint{margin-top:10px;text-align:center;font-size:12.5px;color:var(--mu);font-weight:550;line-height:1.4}
#wt-app .serr{min-height:18px;margin-top:6px;font-size:13px;color:var(--hot);text-align:center;font-weight:650}
#wt-app .sact{position:sticky;bottom:0;z-index:2;display:flex;gap:10px;margin-top:2px;padding:8px 0 4px;background:var(--sf)}
#root #wt-app .del{height:52px;padding:0 18px;border-radius:26px;color:var(--hot);background:color-mix(in srgb,var(--hot) 11%,transparent);font-weight:750;font-size:15px;display:flex;align-items:center;gap:6px}
#root #wt-app .save{flex:1;height:52px;border-radius:26px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16.5px;transition:opacity .2s,transform .14s}
#root #wt-app .save[disabled]{opacity:.45}
/* toast + fx */
#root #wt-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:50px;border-radius:22px;background:#0a2a32;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #wt-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#wt-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:6px}
#root #wt-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#8fe9f5;font-weight:750}
#wt-app .toast.noact{padding-right:16px}
#wt-app .toast.noact button{display:none}
#root #wt-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#wt-app.compact .scroll{padding:10px 12px 12px;overflow:hidden}
#root #wt-app.compact :is(.banner,.nudge,.card,.stats,.sec,.list,.note,.gsub,.hd .seg){display:none}
#wt-app.compact h1{font-size:21px}
#wt-app.compact .eyebrow{font-size:11px}
#root #wt-app.compact .new{width:40px;height:40px}
#wt-app.compact .hd{padding:0}
#root #wt-app.compact .gauge-card{margin-top:10px;padding:8px 12px 10px;border-radius:22px}
#wt-app.compact .gwrap{width:min(232px,100%)}
#wt-app.compact .gmid .v b{font-size:42px}
#wt-app.compact .rate{margin-top:6px;height:28px}
#wt-app.compact .gends{margin-top:0}
#wt-app.compact .empty{margin-top:10px;padding:14px}
#wt-app.compact .empty .art{width:96px}
#wt-app.compact .empty p{display:none}
@keyframes wt-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes wt-draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes wt-fade{from{opacity:0}to{opacity:1}}
@keyframes wt-bar{from{transform:scaleX(0)}to{transform:none}}
@keyframes wt-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes wt-pop{0%{transform:scale(1)}40%{transform:scale(1.08)}100%{transform:scale(1)}}
#wt-app .pop{animation:wt-pop .45s cubic-bezier(.3,1.6,.5,1)}
@media (prefers-reduced-motion:reduce){#wt-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Log a weigh-in"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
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
      if (was !== app.classList.contains('compact')) { lastW = app.clientWidth; renderAll(false); return }
      if (Math.abs(app.clientWidth - lastW) > 2) { lastW = app.clientWidth; paintChart(false); if (sheet) paintTape() }
    })
    ro.observe(app); cleanups.push(() => ro.disconnect())
  } catch {}

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:110px;height:12px;border-radius:6px"></div><div class="sk" style="width:200px;height:32px;border-radius:10px;margin-top:8px"></div></div><div class="sk" style="width:48px;height:48px;border-radius:50%"></div></div>
<div class="sk" style="height:250px;margin-top:14px;border-radius:26px"></div>
<div class="sk" style="height:290px;margin-top:14px;border-radius:22px"></div>
<div class="stats">${'<div class="sk" style="height:96px;border-radius:20px"></div>'.repeat(4)}</div>`

  // ───────────────────────── one rAF loop (tweens, tape inertia, burst) ─────────────────────────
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
  const stopFx = () => { cancelAnimationFrame(raf); raf = 0; for (const t of [...fx]) { try { t.end?.() } catch {} } fx.clear() }
  cleanups.push(() => stopFx())

  function tweenNum(el, from, to) {
    const set = (v) => { el.textContent = nf1.format(r1(v)) }
    if (reduced || from == null || Math.abs(from - to) < 0.05) { set(to); return }
    let t0 = 0
    const tk = { step(now) { if (!t0) t0 = now; const p = Math.min(1, (now - t0) / 900); set(from + (to - from) * (1 - Math.pow(1 - p, 3))); return p < 1 }, end() { set(to) } }
    if (tweenTk) { fx.delete(tweenTk); tweenTk = null }
    set(from); fx.add(tk); tweenTk = tk; kick()
    // headless / backgrounded frames may never fire: land on the true value regardless
    clearTimeout(tweenT)
    tweenT = setTimeout(() => { if (fx.has(tk)) { fx.delete(tk); set(to) } }, 1300)
  }
  let tweenT = 0, tweenTk = null
  cleanups.push(() => clearTimeout(tweenT))
  let fxCanvas = null
  function burst(x, y, big) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = H * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = [PAL.ac, PAL.ac2, PAL.hot, '#ffd166', dark ? '#ffffff' : '#0b3540']
    const ps = Array.from({ length: big ? 90 : 48 }, () => {
      const a = Math.random() * Math.PI * 2, v = 2.5 + Math.random() * (big ? 8 : 6)
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 3, w: 4 + Math.random() * 5, h: 2.5 + Math.random() * 3, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: pal[(Math.random() * pal.length) | 0], life: 1 }
    })
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(2.5, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          p.vy += 0.17 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= 0.011 * dt
          if (p.life <= 0 || p.y > H + 20) continue
          alive++
          g.save(); g.globalAlpha = Math.min(1, p.life * 1.4); g.fillStyle = p.c; g.translate(p.x, p.y); g.rotate(p.rot); g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); g.restore()
        }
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
  const entries = new Map() // d -> { d, kg, at, sample? }
  let goal = null // kg
  let loaded = false
  let range = ['30', '90', '365', 'all'].includes(ctx.state?.range) ? ctx.state.range : '90'
  let showAll = !!ctx.state?.all
  let today = todayKey()
  let animateChart = true
  let lastShownTrend = null

  function sanitize(v) {
    if (!v || typeof v !== 'object' || !validKey(v.d)) return null
    const kg = Number(v.kg)
    if (!Number.isFinite(kg) || kg < 20 || kg > 300) return null
    return { d: v.d, kg: Math.round(kg * 1000) / 1000, at: Number(v.at) || 0, ...(v.sample ? { sample: true } : {}) }
  }
  async function put(e) {
    if (e.sample) return true
    try { await ctx.store.put('w:' + e.d, { d: e.d, kg: e.kg, at: e.at }); return true } catch { toast('Couldn’t save — check your connection'); return false }
  }
  async function del(d) {
    try { await ctx.store.delete('w:' + d) } catch { toast('Couldn’t delete — try again') }
  }
  function saveSettings() {
    ctx.store.put('settings', { unit, goal }).catch(() => toast('Couldn’t save your settings'))
  }

  // Example weigh-ins: ten believable weeks — a slow cut with real-life noise, weekend bumps
  // and a few skipped mornings.
  function examples() {
    const out = []
    const T = parseKey(today)
    let seed = 11
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280 }
    const days = 72
    for (let i = days; i >= 0; i--) {
      const d = addDays(T, -i)
      if (i > 0 && rnd() < 0.16) continue
      const t = (days - i) / days
      const wd = d.getDay()
      let lb = 191.4 - 9.6 * t + 0.9 * Math.sin(t * 9) + (rnd() - 0.5) * 2.2
      if (wd === 1 || wd === 0) lb += 0.9 + rnd() * 0.6
      if (i === 0) lb -= 0.3
      out.push({ d: keyOf(d), kg: Math.round(r1(lb) * LB * 1000) / 1000, at: Date.now(), sample: true })
    }
    return out
  }
  let exOn = false
  const EX_GOAL = Math.round(175 * LB * 1000) / 1000 // the examples' goal (175 lb)
  const saveMeta = () => ctx.store.put('meta', { seeded: true, examples: exOn }).catch(() => {})
  function mergeExamples() {
    if (!exOn) return
    for (const e of examples()) if (!entries.has(e.d)) entries.set(e.d, e)
  }
  function seedExamples() {
    exOn = true; mergeExamples(); saveMeta()
    if (goal == null) { goal = EX_GOAL; saveSettings() }
  }

  async function load() {
    loaded = false
    try {
      const rows = await ctx.store.list()
      entries.clear()
      let seeded = false, metaEx = null
      const legacy = []
      for (const r of rows || []) {
        const k = String(r?.key || '')
        if (k === 'meta') { seeded = !!r.value?.seeded; if (typeof r.value?.examples === 'boolean') metaEx = r.value.examples; continue }
        if (k === 'settings') {
          if (r.value?.unit === 'kg' || r.value?.unit === 'lb') unit = r.value.unit
          const g = Number(r.value?.goal); goal = r.value?.goal != null && g >= 20 && g <= 300 ? g : null
          continue
        }
        if (k.startsWith('w:')) {
          if (r.value?.sample) { legacy.push(k); continue } // an older build stored examples as records
          const e = sanitize(r.value); if (e) entries.set(e.d, e)
        }
      }
      exOn = metaEx ?? legacy.length > 0
      if (legacy.length) { legacy.forEach((k) => ctx.store.delete(k).catch(() => {})); saveMeta() }
      if (!seeded) {
        // first launch: show clearly-marked examples so the screen is alive before any typing
        if (!entries.size) { exOn = true; if (goal == null) { goal = EX_GOAL; saveSettings() } }
        saveMeta()
      }
      mergeExamples()
      loaded = true
      renderAll(true)
    } catch (e) {
      scroller.innerHTML = `<div class="err" role="alert"><b>Couldn’t open your weigh-ins</b><p>${esc(e?.message || 'Storage is not reachable right now.')}</p><button data-act="retry">Retry</button></div>`
    }
  }

  // ───────────────────────── the trend ─────────────────────────
  const ALPHA = 0.1
  let series = [] // ascending: { d, kg, t (trend kg), i (day index from first) }
  function compute() {
    const list = [...entries.values()].sort((a, b) => (a.d < b.d ? -1 : 1))
    series = []
    let prev = null
    for (const e of list) {
      if (!prev) { series.push({ ...e, t: e.kg, i: 0 }); prev = series[0]; continue }
      const gap = Math.max(1, dayDiff(prev.d, e.d))
      const a = 1 - Math.pow(1 - ALPHA, gap)
      const t = prev.t + a * (e.kg - prev.t)
      const s = { ...e, t, i: prev.i + gap }
      series.push(s); prev = s
    }
  }
  const trendNow = () => (series.length ? series[series.length - 1].t : null)
  function trendAt(k) { // trend on day k = the last value on or before k
    let v = null
    for (const s of series) { if (s.d <= k) v = s.t; else break }
    return v
  }
  function weeklyRate() { // kg per week, least squares over the last 21 days of trend
    const from = shiftKey(today, -21)
    const pts = series.filter((s) => s.d >= from)
    if (pts.length < 4 || dayDiff(pts[0].d, pts[pts.length - 1].d) < 7) return null
    const xs = pts.map((s) => dayDiff(from, s.d)), ys = pts.map((s) => s.t)
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length
    let num = 0, den = 0
    for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2 }
    return den ? (num / den) * 7 : null
  }
  const startKg = () => (series.length ? series[0].kg : null)
  const losing = () => goal != null && startKg() != null && goal < startKg()
  function goalInfo() {
    const t = trendNow(), s = startKg()
    if (goal == null || t == null) return null
    const lose = goal < s
    const total = s - goal
    const p = Math.abs(total) < 0.05 ? 1 : clamp((s - t) / total, 0, 1)
    const reached = lose ? t <= goal : t >= goal
    const left = goal - t
    const rate = weeklyRate()
    let eta = null
    if (!reached && rate && Math.sign(rate) === Math.sign(left) && Math.abs(rate) > 0.01) {
      const days = Math.ceil((left / rate) * 7)
      if (days > 0 && days < 730) eta = addDays(parseKey(today), days)
    }
    return { lose, p, reached, left, rate, eta }
  }
  const hasSamples = () => [...entries.values()].some((e) => e.sample)

  // ───────────────────────── gauge (start → goal) ─────────────────────────
  function gaugeSvg(gi) {
    const C = 150, CY = 132, R = 118, SW = 16
    const a0 = Math.PI * 1.08, a1 = Math.PI * 1.92 // left → right over the top
    const pt = (a, r = R) => [C + Math.cos(a) * r, CY + Math.sin(a) * r]
    const [sx, sy] = pt(a0), [ex, ey] = pt(a1)
    const arc = `M${sx.toFixed(2)} ${sy.toFixed(2)}A${R} ${R} 0 0 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`
    const p = gi ? gi.p : 0.5
    let ticks = ''
    for (let i = 0; i <= 20; i++) {
      const a = a0 + (a1 - a0) * (i / 20), big = i % 5 === 0
      const [x1, y1] = pt(a, R - SW / 2 - (big ? 13 : 8)), [x2, y2] = pt(a, R - SW / 2 - 4)
      ticks += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${PAL.mu}" stroke-opacity="${big ? 0.55 : 0.28}" stroke-width="${big ? 2 : 1.4}" stroke-linecap="round"/>`
    }
    const deg = ((a0 + (a1 - a0) * p) * 180) / Math.PI
    const [gx, gy] = pt(a1, R)
    return `<svg class="gauge" viewBox="0 0 300 150" aria-hidden="true">
<defs><linearGradient id="wt-gg" x1="0" x2="1"><stop offset="0" stop-color="${PAL.ac}"/><stop offset="1" stop-color="${PAL.ac2}"/></linearGradient></defs>
<path d="${arc}" fill="none" stroke="${dark ? mix(PAL.bg, PAL.tx, 0.1) : mix('#ffffff', PAL.ac, 0.12)}" stroke-width="${SW}" stroke-linecap="round"/>
${gi ? `<path class="fill" d="${arc}" pathLength="1" fill="none" stroke="url(#wt-gg)" stroke-width="${SW}" stroke-linecap="round" stroke-dasharray="1 1" stroke-dashoffset="${(1 - Math.max(0.001, p)).toFixed(4)}"/>` : ''}
${ticks}
${gi ? `<circle cx="${gx.toFixed(1)}" cy="${gy.toFixed(1)}" r="11" fill="${PAL.sf}" stroke="${gi.reached ? PAL.ac2 : PAL.hair}" stroke-width="2"/><g transform="translate(${(gx - 7).toFixed(1)} ${(gy - 7.5).toFixed(1)}) scale(.62)" stroke="${gi.reached ? PAL.ac2 : PAL.mu}" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round">${I.flag}</g>` : ''}
<g class="needle" style="transform:rotate(${deg.toFixed(2)}deg)"><line x1="${C + R - SW / 2 - 26}" y1="${CY}" x2="${C + R - SW / 2 - 6}" y2="${CY}" stroke="${PAL.tx}" stroke-width="3.4" stroke-linecap="round"/><circle cx="${C + R}" cy="${CY}" r="10" fill="${PAL.sf}" stroke="${PAL.tx}" stroke-width="3.5"/></g>
</svg>`
  }

  function heroHtml() {
    const t = trendNow()
    const last = series[series.length - 1]
    const gi = goalInfo()
    const rate = weeklyRate()
    let rateHtml = ''
    if (rate == null) rateHtml = `<span class="rate">${ic(I.wave)}Rate shows after a week of weigh-ins</span>`
    else {
      const flat = Math.abs(toU(rate)) < 0.05
      const toward = gi && !gi.reached ? Math.sign(rate) === Math.sign(gi.left) : null
      const cls = flat || toward == null ? '' : toward ? 'good' : 'bad'
      rateHtml = `<span class="rate ${cls}">${ic(flat ? I.flat : rate < 0 ? I.down : I.up)}${flat ? 'Holding steady' : `${fmtD(rate)} ${unit} / week`}</span>`
    }
    const dev = last.kg - last.t
    const lastTxt = `<span>Last weigh-in <b>${fmtW(last.kg)}</b> · ${esc(dayLabel(last.d))}${Math.abs(toU(dev)) >= 0.05 ? ' ·' : ''}</span>${Math.abs(toU(dev)) >= 0.05 ? ` <span>${nf1.format(Math.abs(r1(toU(dev))))} ${dev > 0 ? 'above' : 'below'} trend</span>` : ''}`
    return `<button class="gauge-card" data-act="goal" aria-label="Trend ${fmtW(t)} ${unit}. Edit goal">
<div class="gwrap">${gaugeSvg(gi)}<div class="gmid"><span class="k">${gi?.reached ? 'Goal reached' : 'Trend weight'}</span><span class="v"><b class="tw">${fmtW(t)}</b><em>${unit}</em></span></div></div>
<div class="gends"><span>Start<b>${fmtW(startKg())}</b></span>${gi ? `<span class="r">Goal<b>${fmtW(goal)}</b></span>` : '<span class="r">Goal<b>Set one</b></span>'}</div>
${rateHtml}
<div class="gsub">${lastTxt}</div>
</button>`
  }

  // ───────────────────────── chart ─────────────────────────
  let geo = null
  function monotonePath(P) {
    if (P.length < 2) return ''
    const n = P.length, dx = [], dy = [], m = [], s = []
    for (let i = 0; i < n - 1; i++) { dx[i] = P[i + 1][0] - P[i][0]; dy[i] = P[i + 1][1] - P[i][1]; s[i] = dx[i] ? dy[i] / dx[i] : 0 }
    m[0] = s[0]; m[n - 1] = s[n - 2]
    for (let i = 1; i < n - 1; i++) m[i] = s[i - 1] * s[i] <= 0 ? 0 : (s[i - 1] + s[i]) / 2
    for (let i = 0; i < n - 1; i++) {
      if (s[i] === 0) { m[i] = 0; m[i + 1] = 0; continue }
      const a = m[i] / s[i], b = m[i + 1] / s[i], h = a * a + b * b
      if (h > 9) { const tt = 3 / Math.sqrt(h); m[i] = tt * a * s[i]; m[i + 1] = tt * b * s[i] }
    }
    let d = `M${P[0][0].toFixed(1)} ${P[0][1].toFixed(1)}`
    for (let i = 0; i < n - 1; i++) {
      const h = dx[i] / 3
      d += `C${(P[i][0] + h).toFixed(1)} ${(P[i][1] + m[i] * h).toFixed(1)} ${(P[i + 1][0] - h).toFixed(1)} ${(P[i + 1][1] - m[i + 1] * h).toFixed(1)} ${P[i + 1][0].toFixed(1)} ${P[i + 1][1].toFixed(1)}`
    }
    return d
  }
  function niceStep(span) {
    const raw = span / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
  }
  function paintChart(fresh) {
    const box = scroller.querySelector('.chartbox')
    if (!box) return
    const W = Math.max(200, box.clientWidth), H = 212
    const from = range === 'all' ? (series[0]?.d || today) : shiftKey(today, -(Number(range) - 1))
    const pts = series.filter((s) => s.d >= from)
    if (!pts.length) { geo = null; box.innerHTML = `<div class="msg">No weigh-ins in this range yet.</div>`; return }
    if (series.length === 1) { geo = null; box.innerHTML = `<div class="msg">One weigh-in so far. Your trend line appears with the second — same time tomorrow?</div>`; return }
    const d0 = pts[0].d > from ? pts[0].d : from
    const spanDays = Math.max(1, dayDiff(d0, today))
    const pl = 6, pr = 40, pt = 16, pb = 26
    const X = (k) => pl + (dayDiff(d0, k) / spanDays) * (W - pl - pr)
    let lo = Infinity, hi = -Infinity
    for (const s of pts) { const a = toU(s.kg), b = toU(s.t); lo = Math.min(lo, a, b); hi = Math.max(hi, a, b) }
    const gU = goal != null ? toU(goal) : null
    let span = Math.max(hi - lo, unit === 'lb' ? 3 : 1.5)
    if (gU != null && gU >= lo - span * 0.7 && gU <= hi + span * 0.7) { lo = Math.min(lo, gU); hi = Math.max(hi, gU); span = hi - lo }
    const mid = (lo + hi) / 2
    lo = mid - span * 0.62; hi = mid + span * 0.62
    const step = niceStep(hi - lo)
    const Y = (v) => pt + (1 - (v - lo) / (hi - lo)) * (H - pt - pb)
    let grid = ''
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
      const y = Y(v)
      grid += `<line x1="${pl}" x2="${W - pr + 6}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${PAL.grid}" stroke-width="1"/><text x="${W - 2}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" font-weight="650" fill="${PAL.mu}">${step < 1 ? nf1.format(v) : nf0.format(Math.round(v))}</text>`
    }
    // x labels: 4 evenly spaced dates
    let xl = ''
    for (let i = 0; i < 4; i++) {
      const k = shiftKey(d0, Math.round((spanDays * (i + 0.5)) / 4))
      const label = spanDays > 200 ? fmtMon.format(parseKey(k)) : fmtMonD.format(parseKey(k))
      xl += `<text x="${X(k).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="11" font-weight="650" fill="${PAL.mu}">${esc(label)}</text>`
    }
    const P = pts.map((s) => [X(s.d), Y(toU(s.t))])
    const line = monotonePath(P)
    const area = P.length > 1 ? `${line}L${P[P.length - 1][0].toFixed(1)} ${H - pb}L${P[0][0].toFixed(1)} ${H - pb}Z` : ''
    const dense = pts.length > 70
    const rDot = dense ? 2 : pts.length > 40 ? 2.8 : 3.4
    let sink = '', dots = ''
    for (const s of pts) {
      const x = X(s.d), y = Y(toU(s.kg)), yt = Y(toU(s.t))
      if (!dense && Math.abs(y - yt) > 1.5) sink += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${yt.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${s.kg > s.t ? PAL.hot : PAL.ac}" stroke-opacity="${pts.length > 40 ? 0.4 : 0.6}" stroke-width="${pts.length > 40 ? 1.3 : 1.8}" stroke-linecap="round"/>`
      dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rDot}" fill="${PAL.sf}" stroke="${s.kg > s.t ? PAL.hot : PAL.mu}" stroke-width="${dense ? 1.3 : 1.7}"/>`
    }
    let goalLine = ''
    if (gU != null && gU >= lo && gU <= hi) {
      const y = Y(gU)
      goalLine = `<line x1="${pl}" x2="${W - pr + 6}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${PAL.good}" stroke-width="1.6" stroke-dasharray="5 5"/><text x="${pl + 2}" y="${(y - 6).toFixed(1)}" font-size="11" font-weight="750" fill="${PAL.good}">Goal ${nf1.format(r1(gU))}</text>`
    }
    const lastP = P[P.length - 1]
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="${fresh && animateChart && !reduced ? 'anim' : ''}" role="img" aria-label="Weight chart, ${pts.length} weigh-ins">
<defs><linearGradient id="wt-ar" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${PAL.ac}" stop-opacity="${dark ? 0.3 : 0.22}"/><stop offset="1" stop-color="${PAL.ac}" stop-opacity="0"/></linearGradient>
<linearGradient id="wt-ln" x1="0" x2="1"><stop offset="0" stop-color="${PAL.ac}"/><stop offset="1" stop-color="${PAL.ac2}"/></linearGradient></defs>
${grid}${goalLine}
${area ? `<path class="tarea" d="${area}" fill="url(#wt-ar)"/>` : ''}
<g class="dots">${sink}${dots}</g>
${line ? `<path class="tline" d="${line}" pathLength="1" fill="none" stroke="url(#wt-ln)" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
<circle cx="${lastP[0].toFixed(1)}" cy="${lastP[1].toFixed(1)}" r="5.5" fill="${PAL.ac2}" stroke="${PAL.sf}" stroke-width="2.5"/>
${xl}
<g class="cross" style="display:none"><line class="cl" y1="${pt - 4}" y2="${H - pb}" stroke="${PAL.tx}" stroke-opacity=".35" stroke-width="1.2" stroke-dasharray="3 3"/><circle class="cr" r="5" fill="${PAL.ac}" stroke="${PAL.sf}" stroke-width="2"/><circle class="cw" r="4.5" fill="${PAL.sf}" stroke="${PAL.tx}" stroke-width="2"/></g>
</svg><div class="tip"></div>`
    geo = { pts: pts.map((s) => ({ s, x: X(s.d), y: Y(toU(s.kg)), yt: Y(toU(s.t)) })), W }
  }
  // scrub: drag a finger across the chart (vertical moves still scroll the page)
  let hideTip = 0
  function scrubAt(clientX) {
    const box = scroller.querySelector('.chartbox')
    if (!box || !geo) return
    const r = box.getBoundingClientRect(), x = clientX - r.left
    let best = geo.pts[0]
    for (const p of geo.pts) if (Math.abs(p.x - x) < Math.abs(best.x - x)) best = p
    const g = box.querySelector('.cross'), tip = box.querySelector('.tip')
    if (!g || !tip) return
    g.style.display = ''
    g.querySelector('.cl').setAttribute('x1', best.x); g.querySelector('.cl').setAttribute('x2', best.x)
    g.querySelector('.cr').setAttribute('cx', best.x); g.querySelector('.cr').setAttribute('cy', best.yt)
    g.querySelector('.cw').setAttribute('cx', best.x); g.querySelector('.cw').setAttribute('cy', best.y)
    const dv = best.s.kg - best.s.t
    tip.innerHTML = `<b>${fmtW(best.s.kg)} ${unit}</b> · trend ${fmtW(best.s.t)}<small>${esc(fmtMed.format(parseKey(best.s.d)))}${Math.abs(toU(dv)) >= 0.05 ? ` · ${fmtD(dv)} vs trend` : ''}</small>`
    tip.classList.add('on')
    const tw = tip.offsetWidth
    tip.style.left = clamp(best.x - tw / 2, 0, r.width - tw) + 'px'
    clearTimeout(hideTip)
  }
  function endScrub(delay = 1600) {
    clearTimeout(hideTip)
    hideTip = setTimeout(() => {
      const box = scroller.querySelector('.chartbox'); if (!box) return
      box.querySelector('.tip')?.classList.remove('on'); const g = box.querySelector('.cross'); if (g) g.style.display = 'none'
    }, delay)
  }
  cleanups.push(() => clearTimeout(hideTip))

  // ───────────────────────── stats ─────────────────────────
  function statsHtml() {
    const t = trendNow()
    const t7 = trendAt(shiftKey(today, -7)), t30 = trendAt(shiftKey(today, -30))
    const gi = goalInfo()
    const ch = (old) => {
      if (old == null) return { v: '—', s: 'Not enough history', c: '' }
      const d = t - old
      const good = gi ? (gi.lose ? d < 0 : d > 0) : null
      return { v: fmtD(d), s: Math.abs(toU(d)) < 0.05 ? 'Flat' : good == null ? (d < 0 ? 'Trending down' : 'Trending up') : good ? 'Toward your goal' : 'Away from your goal', c: Math.abs(toU(d)) < 0.05 || good == null ? '' : good ? 'g' : 'b' }
    }
    const a = ch(t7), b = ch(t30)
    // goal tile
    let gv = 'Set a goal', gs = 'Tap to choose a target', gbar = ''
    if (gi) {
      if (gi.reached) { gv = 'Reached'; gs = `Trend is past ${fmtW(goal)} ${unit}` }
      else { gv = `${nf1.format(Math.abs(r1(toU(gi.left))))}<em>${unit} to go</em>`; gs = gi.eta ? `On pace for ${fmtMonD.format(gi.eta)}` : 'No ETA at this pace' }
      gbar = `<span class="bar"><i style="width:${Math.round(gi.p * 100)}%"></i></span>`
    }
    // consistency: weigh-ins in the last 14 days
    let n14 = 0, cells = ''
    for (let i = 13; i >= 0; i--) { const on = entries.has(shiftKey(today, -i)); if (on) n14++; cells += `<i class="${on ? 'on' : ''}"></i>` }
    let streak = 0
    for (let k = entries.has(today) ? today : shiftKey(today, -1); entries.has(k); k = shiftKey(k, -1)) streak++
    return `<div class="stats">
<div class="st" style="animation-delay:.04s"><span class="k">${ic(I.cal)}7 days</span><span class="v">${a.v}${a.v !== '—' ? `<em>${unit}</em>` : ''}</span><span class="s ${a.c}">${a.s}</span></div>
<div class="st" style="animation-delay:.08s"><span class="k">${ic(I.wave)}30 days</span><span class="v">${b.v}${b.v !== '—' ? `<em>${unit}</em>` : ''}</span><span class="s ${b.c}">${b.s}</span></div>
<button class="st" data-act="goal" style="animation-delay:.12s"><span class="k">${ic(I.flag)}Goal</span><span class="v">${gv}</span><span class="s">${esc(gs)}</span>${gbar}</button>
<div class="st" style="animation-delay:.16s"><span class="k">${ic(I.scale)}Weigh-ins</span><span class="v">${n14}<em>of 14 days</em></span><span class="s">${streak > 1 ? `${streak}-day streak` : streak === 1 ? 'Logged today' : 'Weigh in to start a streak'}</span><span class="wk">${cells}</span></div>
</div>`
  }

  // ───────────────────────── history ─────────────────────────
  function historyHtml() {
    const list = [...series].reverse()
    const shown = showAll ? list : list.slice(0, 8)
    let html = '', mo = ''
    const maxDev = Math.max(unit === 'lb' ? 2 : 1, ...list.slice(0, 60).map((s) => Math.abs(toU(s.kg - s.t))))
    for (const s of shown) {
      const m = fmtMonY.format(parseKey(s.d))
      if (m !== mo) { if (mo) html += '</div>'; html += `<div class="mo">${esc(m)}</div><div>`; mo = m }
      const dv = toU(s.kg - s.t)
      const w = Math.min(50, (Math.abs(dv) / maxDev) * 50)
      const bar = Math.abs(dv) < 0.05 ? '' : dv > 0 ? `<i class="hi" style="left:50%;width:${w.toFixed(1)}%"></i>` : `<i class="lo" style="left:${(50 - w).toFixed(1)}%;width:${w.toFixed(1)}%"></i>`
      const dt = parseKey(s.d)
      html += `<button class="row" data-edit="${s.d}"><span class="dt"><b>${dt.getDate()}</b><small>${esc(fmtWd.format(dt))}</small></span>
<span class="mid"><span class="dev"><u></u>${bar}</span><span class="cap">${Math.abs(dv) < 0.05 ? 'Right on the trend' : `${nf1.format(Math.abs(r1(dv)))} ${dv > 0 ? 'above' : 'below'} trend ${fmtW(s.t)}`}</span></span>
<span class="wv"><b>${fmtW(s.kg)}</b><small>${s.sample ? '<span class="ex">EXAMPLE</span>' : unit}</small></span></button>`
    }
    if (mo) html += '</div>'
    const more = list.length > 8 ? `<button class="more ${showAll ? 'up' : ''}" data-act="all">${showAll ? 'Show less' : `Show all ${list.length}`}${ic(I.chev)}</button>` : ''
    return `<div class="sec"><h3>Weigh-ins</h3><small>${list.length} logged</small></div><div class="list">${html}${more}</div>`
  }

  function emptyHtml() {
    const art = `<svg class="art" viewBox="0 6 150 76" aria-hidden="true"><defs><linearGradient id="wt-ea" x1="0" x2="1"><stop offset="0" stop-color="${PAL.ac}"/><stop offset="1" stop-color="${PAL.ac2}"/></linearGradient></defs>
<path d="M8 70 C30 44 40 62 58 50 S88 30 104 40 S130 22 142 18" fill="none" stroke="url(#wt-ea)" stroke-width="5" stroke-linecap="round"/>
${[[18, 58], [34, 52], [48, 62], [66, 44], [80, 46], [96, 30], [112, 44], [128, 26]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" fill="${PAL.sf}" stroke="${PAL.mu}" stroke-width="2"/>`).join('')}</svg>`
    return `<div class="empty">${art}<h2>Start your trend</h2><p>Weigh in once a day. The trend line smooths out water and food swings so you see where you’re really heading.</p>
<div class="acts"><button class="cta" data-act="log">Log a weigh-in</button><button class="cta alt" data-act="example">Try an example</button></div></div>`
  }

  function headline() {
    if (!series.length) return 'Weigh-ins'
    if (series.length < 2) return 'Day one'
    const d = r1(toU(trendNow() - series[0].t))
    if (Math.abs(d) < 0.1) return 'Holding steady'
    return `${d < 0 ? 'Down' : 'Up'} ${nf1.format(Math.abs(d))} ${unit}`
  }

  // ───────────────────────── render ─────────────────────────
  function renderAll(fresh) {
    today = todayKey()
    compute()
    const n = series.length
    const scrollTop = scroller.scrollTop
    const head = `<div class="hd"><div class="t"><div class="eyebrow">${ic(I.wave)}${n && hasSamples() ? '<span class="tag">Example data</span>' : 'Weight trend'}</div><h1>${esc(headline())}</h1></div>
<div class="seg" role="group" aria-label="Unit"><button data-unit="lb" class="${unit === 'lb' ? 'on' : ''}">lb</button><button data-unit="kg" class="${unit === 'kg' ? 'on' : ''}">kg</button></div>
<button class="new" data-act="log" aria-label="Log a weigh-in">${ic(I.plus)}</button></div>`
    if (!n) {
      scroller.innerHTML = head + emptyHtml() + `<p class="note">Your weigh-ins stay in this widget’s storage, one entry per day.</p>`
      lastShownTrend = null
      return
    }
    const banner = hasSamples() ? `<div class="banner"><span>These are example weigh-ins so you can explore. Clear them when you’re ready to start.</span><button class="ghost" data-act="clear-ex">Clear</button></div>` : ''
    const nudge = !entries.has(today) ? `<div class="nudge"><span class="ico">${ic(I.scale)}</span><span class="tx"><b>No weigh-in today</b><small>Mornings give the cleanest trend</small></span><button class="pill" data-act="log">Weigh in</button></div>` : ''
    const RL = { '30': '1M', '90': '3M', '365': '1Y', all: 'All' }
    const chart = `<div class="card"><div class="ch"><h3>Trend</h3><div class="seg" role="group" aria-label="Range">${Object.entries(RL).map(([k, l]) => `<button data-range="${k}" class="${range === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
<div class="chartbox"></div>
<div class="legend"><span><i></i>Trend</span><span><i class="dt"></i>Weigh-in</span><span><i class="sk2"></i>Off-trend</span>${goal != null ? '<span><i class="gl"></i>Goal</span>' : ''}</div></div>`
    scroller.innerHTML = head + banner + nudge + heroHtml() + chart + statsHtml() + historyHtml() +
      `<p class="note">The trend is a smoothed moving average: each weigh-in moves it 10% of the way, so one salty dinner barely nudges it.</p>`
    if (!fresh) scroller.scrollTop = scrollTop
    paintChart(fresh)
    const tw = scroller.querySelector('.tw')
    const t = toU(trendNow())
    if (tw) tweenNum(tw, lastShownTrend ?? (fresh ? null : null), t)
    lastShownTrend = t
    // needle sweep on first paint
    if (fresh && !reduced) {
      const nd = scroller.querySelector('.gauge .needle'), fl = scroller.querySelector('.gauge .fill')
      if (nd) {
        const target = nd.style.transform
        nd.style.transition = 'none'; nd.style.transform = 'rotate(194deg)'
        if (fl) { fl.dataset.to = fl.getAttribute('stroke-dashoffset'); fl.style.transition = 'none'; fl.setAttribute('stroke-dashoffset', '0.999') }
        void nd.getBoundingClientRect()
        setTimeout(() => { nd.style.transition = ''; nd.style.transform = target; if (fl) { fl.style.transition = ''; fl.setAttribute('stroke-dashoffset', fl.dataset.to) } }, 60)
      }
    }
    animateChart = false
  }

  // ───────────────────────── events ─────────────────────────
  scroller.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button')
    if (!b) return
    if (b.dataset.unit && b.dataset.unit !== unit) { unit = b.dataset.unit; lastShownTrend = null; saveSettings(); renderAll(false); return }
    if (b.dataset.range) { range = b.dataset.range; ctx.setState?.({ range }); animateChart = true; scroller.querySelectorAll('[data-range]').forEach((x) => x.classList.toggle('on', x === b)); paintChart(true); return }
    if (b.dataset.edit) { openSheet('entry', b.dataset.edit); return }
    const act = b.dataset.act
    if (act === 'log') openSheet('entry', today)
    else if (act === 'goal') openSheet('goal')
    else if (act === 'retry') { scroller.innerHTML = '<div class="sk" style="height:250px;margin-top:40px;border-radius:26px"></div>'; load() }
    else if (act === 'all') { showAll = !showAll; ctx.setState?.({ all: showAll }); renderAll(false) }
    else if (act === 'example') {
      seedExamples(); animateChart = true; renderAll(true)
    } else if (act === 'clear-ex') {
      const gone = [...entries.values()].filter((e) => e.sample)
      const oldGoal = goal
      for (const e of gone) entries.delete(e.d)
      exOn = false; saveMeta()
      if (!entries.size) { goal = null; saveSettings() }
      renderAll(false)
      toast(`Cleared ${gone.length} example weigh-ins`, () => {
        exOn = true; mergeExamples(); saveMeta()
        if (goal == null && oldGoal != null) { goal = oldGoal; saveSettings() }
        renderAll(false)
      })
    }
  })
  {
    let scrubbing = false, sx = 0, sy = 0, decided = false
    scroller.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.chartbox')) return
      scrubbing = true; decided = e.pointerType === 'mouse'; sx = e.clientX; sy = e.clientY
      if (decided) scrubAt(e.clientX)
    })
    scroller.addEventListener('pointermove', (e) => {
      if (!scrubbing) return
      if (!decided) {
        const dx = Math.abs(e.clientX - sx), dy = Math.abs(e.clientY - sy)
        if (dx < 6 && dy < 6) return
        if (dy > dx) { scrubbing = false; return }
        decided = true
      }
      scrubAt(e.clientX)
    })
    const up = (e) => { if (!scrubbing) return; if (!decided) scrubAt(e.clientX); scrubbing = false; endScrub() }
    scroller.addEventListener('pointerup', up)
    scroller.addEventListener('pointercancel', () => { scrubbing = false; endScrub(400) })
  }

  // ───────────────────────── sheet: weigh-in / goal on a scale tape ─────────────────────────
  let sheet = null // { mode, d, value (display unit, 0.1), editing }
  let closeT = 0, openT = 0
  const PX = 9 // pixels per 0.1
  function defaultValue() {
    const last = series[series.length - 1]
    if (last) return r1(toU(last.kg))
    return unit === 'lb' ? 170 : 77
  }
  function openSheet(mode, d) {
    if (mode === 'entry') {
      const key = d && validKey(d) ? d : today
      const ex = entries.get(key)
      sheet = { mode, d: key, value: ex ? r1(toU(ex.kg)) : defaultValue(), editing: !!ex && !ex.sample }
    } else {
      const v = goal != null ? r1(toU(goal)) : series.length ? r1(toU(trendNow()) + (unit === 'lb' ? -10 : -5)) : (unit === 'lb' ? 160 : 72)
      sheet = { mode, value: v, editing: goal != null }
    }
    clearTimeout(toastT); toastEl.classList.remove('on'); undoFn = null
    layer.setAttribute('aria-label', mode === 'goal' ? 'Set your goal' : 'Log a weigh-in')
    paintSheet()
    clearTimeout(closeT)
    layer.classList.add('show')
    paintTape()
    panel.style.transform = ''
    void panel.offsetHeight // commit the closed position so the slide-up transitions
    layer.classList.add('open')
    clearTimeout(openT); openT = setTimeout(() => paintTape(), 40)
    const on = sbody.querySelector('.chip.on'); if (on) { try { on.scrollIntoView({ inline: 'center', block: 'nearest' }) } catch {} }
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    clearTimeout(closeT)
    stopTape()
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; sheet = null }, 340)
  }
  cleanups.push(() => { clearTimeout(closeT); clearTimeout(openT) })

  function chipsHtml() {
    let h = ''
    for (let i = 20; i >= 0; i--) {
      const k = shiftKey(today, -i), dt = parseKey(k)
      h += `<button class="chip ${k === sheet.d ? 'on' : ''} ${entries.has(k) ? 'has' : ''}" data-day="${k}" aria-label="${esc(fmtMed.format(dt))}"><small>${i === 0 ? 'Today' : esc(fmtWd.format(dt))}</small><b>${dt.getDate()}</b></button>`
    }
    return h
  }
  function paintSheet() {
    const s = sheet
    if (!s) return
    const isGoal = s.mode === 'goal'
    sbody.innerHTML = `<div class="shd"><b>${isGoal ? (s.editing ? 'Edit your goal' : 'Set your goal') : s.editing ? 'Edit weigh-in' : 'Log a weigh-in'}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
${isGoal ? '' : `<span class="lbl">${esc(dayLabel(s.d) === 'Today' ? 'Today · ' + fmtMonD.format(parseKey(s.d)) : fmtMed.format(parseKey(s.d)))}</span><div class="chips">${chipsHtml()}</div>`}
<div class="readout"><input class="num" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" aria-label="${isGoal ? 'Goal weight' : 'Weight'} in ${unit}" value="${nf1.format(s.value)}"><em>${unit}</em></div>
<div class="rdelta"></div>
<div class="tape" aria-hidden="true"><canvas></canvas><i class="needle"></i></div>
<div class="nudges"><button class="nb" data-s="dn" aria-label="Minus 0.1">${ic(I.minus)}0.1</button><button class="nb" data-s="up" aria-label="Plus 0.1">${ic(I.plus)}0.1</button></div>
<div class="shint">${isGoal ? 'Slide the scale or type a number. The gauge tracks your trend from your first weigh-in to this goal.' : 'Slide the scale or tap the number to type. One weigh-in per day — logging again replaces it.'}</div>
<div class="serr" role="alert"></div>
<div class="sact">${s.editing ? `<button class="del" data-s="del">${ic(I.trash)}${isGoal ? 'Remove' : 'Delete'}</button>` : ''}<button class="save" data-s="save">${isGoal ? 'Save goal' : 'Save weigh-in'}</button></div>`
    paintDelta()
    bindTape()
  }
  let measureCv = null
  function fitInput() {
    const inp = sbody.querySelector('.num'); if (!inp) return
    try {
      measureCv = measureCv || document.createElement('canvas')
      const g = measureCv.getContext('2d'), cs = getComputedStyle(inp)
      g.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
      inp.style.width = Math.ceil(Math.max(60, g.measureText(String(inp.value || '0')).width) + 6) + 'px'
    } catch {}
  }
  function paintDelta() {
    fitInput()
    const el = sbody.querySelector('.rdelta'); if (!el || !sheet) return
    const kg = fromU(sheet.value)
    if (sheet.mode === 'goal') {
      const t = trendNow()
      if (t == null) { el.textContent = ''; return }
      const d = kg - t
      el.innerHTML = Math.abs(toU(d)) < 0.05 ? 'That’s right where your trend is' : `<b>${nf1.format(Math.abs(r1(toU(d))))} ${unit}</b> ${d < 0 ? 'below' : 'above'} your trend of ${fmtW(t)}`
      return
    }
    // preview where the trend would land with this weigh-in
    const prev = series.filter((s) => s.d < sheet.d).pop()
    if (!prev) { el.textContent = series.length ? '' : 'Your first point — the trend starts here'; return }
    const gap = Math.max(1, dayDiff(prev.d, sheet.d))
    const nt = prev.t + (1 - Math.pow(1 - ALPHA, gap)) * (kg - prev.t)
    const d = kg - nt
    const cls = Math.abs(toU(d)) < 0.05 ? '' : d > 0 ? 'b' : 'g'
    el.innerHTML = `Trend → <b>${fmtW(nt)}</b> · <span class="${cls}">${Math.abs(toU(d)) < 0.05 ? 'on the trend' : `${nf1.format(Math.abs(r1(toU(d))))} ${d > 0 ? 'above' : 'below'}`}</span>`
  }

  // the tape: a canvas ruler that slides under a fixed needle, with inertia
  let tapeFx = null, tapeTimer = 0
  function setValue(v, fromInput) {
    const [a, b] = RANGE()
    const nv = clamp(Math.round(v * 10) / 10, a, b)
    if (!sheet) return
    sheet.value = nv
    if (!fromInput) {
      sheet.bad = false; const er = sbody.querySelector('.serr'); if (er) er.textContent = ''
      const inp = sbody.querySelector('.num'); if (inp && document.activeElement !== inp) inp.value = nf1.format(nv)
    }
    paintTape(); paintDelta()
  }
  function paintTape() {
    const cv = sbody.querySelector('.tape canvas'); if (!cv || !sheet) return
    const W = cv.clientWidth || 360, H = 84, dpr = Math.min(2, window.devicePixelRatio || 1)
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr) }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H)
    const v = sheet.pos ?? sheet.value
    const c = W / 2
    const first = Math.floor((v - c / PX / 10) * 10) - 1, last = Math.ceil((v + c / PX / 10) * 10) + 1
    const [a, b] = RANGE()
    g.font = '650 12px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif'; g.textAlign = 'center'
    for (let i = first; i <= last; i++) {
      const val = i / 10
      if (val < a || val > b) continue
      const x = c + (val - v) * 10 * PX
      const whole = i % 10 === 0, half = i % 5 === 0
      g.strokeStyle = whole ? PAL.tx : PAL.mu
      g.globalAlpha = whole ? 0.85 : half ? 0.55 : 0.32
      g.lineWidth = whole ? 2 : 1.4
      g.beginPath(); g.moveTo(x, 6); g.lineTo(x, whole ? 42 : half ? 32 : 22); g.stroke()
      if (whole) { g.globalAlpha = Math.abs(x - c) < 14 ? 1 : 0.7; g.fillStyle = PAL.mu; g.fillText(nf0.format(val), x, 68) }
    }
    g.globalAlpha = 1
    // goal marker on the entry tape
    if (sheet.mode === 'entry' && goal != null) {
      const x = c + (r1(toU(goal)) - v) * 10 * PX
      if (x > -10 && x < W + 10) { g.fillStyle = PAL.good; g.beginPath(); g.moveTo(x - 5, 78); g.lineTo(x + 5, 78); g.lineTo(x, 70); g.closePath(); g.fill() }
    }
  }
  function stopTape() { if (tapeFx) { fx.delete(tapeFx); tapeFx = null } clearTimeout(tapeTimer); if (sheet) delete sheet.pos }
  cleanups.push(() => clearTimeout(tapeTimer))
  function bindTape() {
    const tape = sbody.querySelector('.tape'); if (!tape) return
    let lastX = 0, lastT = 0, vel = 0, down = false, startV = 0, startX = 0
    tape.addEventListener('pointerdown', (e) => {
      stopTape(); down = true; startX = lastX = e.clientX; lastT = performance.now(); vel = 0; startV = sheet.value; sheet.pos = sheet.value
      try { tape.setPointerCapture(e.pointerId) } catch {}
      sbody.querySelector('.num')?.blur()
    })
    tape.addEventListener('pointermove', (e) => {
      if (!down || !sheet) return
      const now = performance.now(), dt = Math.max(1, now - lastT)
      vel = 0.75 * vel + 0.25 * ((e.clientX - lastX) / dt)
      lastX = e.clientX; lastT = now
      const [a, b] = RANGE()
      sheet.pos = clamp(startV - (e.clientX - startX) / PX / 10, a, b)
      const nv = Math.round(sheet.pos * 10) / 10
      if (nv !== sheet.value || sheet.bad) { sheet.value = nv; sheet.bad = false; sbody.querySelector('.serr').textContent = ''; const inp = sbody.querySelector('.num'); if (inp) inp.value = nf1.format(nv); paintDelta() }
      paintTape()
    })
    const release = () => {
      if (!down || !sheet) return
      down = false
      if (performance.now() - lastT > 80) vel = 0
      let v = vel * 16 // px per frame
      if (reduced || Math.abs(v) < 0.6) { delete sheet.pos; setValue(sheet.value); return }
      let last = 0
      tapeFx = {
        step(now) {
          if (!sheet || sheet.pos == null) return false
          const dt = last ? Math.min(3, (now - last) / 16.7) : 1; last = now
          const [a, b] = RANGE()
          sheet.pos = clamp(sheet.pos - (v * dt) / PX / 10, a, b)
          v *= Math.pow(0.94, dt)
          const nv = Math.round(sheet.pos * 10) / 10
          if (nv !== sheet.value) { sheet.value = nv; const inp = sbody.querySelector('.num'); if (inp) inp.value = nf1.format(nv); paintDelta() }
          paintTape()
          return Math.abs(v) > 0.25 && sheet.pos > a && sheet.pos < b
        },
        end() { if (sheet) { delete sheet.pos; setValue(sheet.value) } tapeFx = null }
      }
      fx.add(tapeFx); kick()
      // frames may never fire (backgrounded / headless): settle where the finger left it
      tapeTimer = setTimeout(() => { if (tapeFx) { fx.delete(tapeFx); tapeFx.end() } }, 1600)
    }
    tape.addEventListener('pointerup', release)
    tape.addEventListener('pointercancel', release)
    const inp = sbody.querySelector('.num')
    inp.addEventListener('focus', () => { try { inp.select() } catch {} })
    inp.addEventListener('input', () => {
      fitInput()
      const v = parseFloat(inp.value.replace(',', '.'))
      const [a, b] = RANGE()
      const er = sbody.querySelector('.serr')
      const rd = sbody.querySelector('.rdelta')
      if (!Number.isFinite(v)) { sheet.bad = true; er.textContent = ''; rd.textContent = ''; return }
      if (v < a || v > b) { sheet.bad = true; er.textContent = `Enter a weight between ${a} and ${b} ${unit}`; rd.textContent = ''; return }
      sheet.bad = false; er.textContent = ''
      setValue(v, true)
    })
    inp.addEventListener('blur', () => { if (sheet && !sheet.bad) { inp.value = nf1.format(sheet.value); fitInput() } })
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur() } })
  }

  sbody.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button'); if (!b || !sheet) return
    if (b.dataset.day) {
      const k = b.dataset.day, ex = entries.get(k)
      sheet.d = k; sheet.editing = !!ex && !ex.sample; sheet.bad = false
      if (ex) sheet.value = r1(toU(ex.kg))
      const sl = sbody.querySelector('.chips').scrollLeft
      paintSheet(); paintTape()
      const ch = sbody.querySelector('.chips'); if (ch) ch.scrollLeft = sl
      return
    }
    const s = b.dataset.s
    if (s === 'close') closeSheet()
    else if (s === 'dn' || s === 'up') { stopTape(); setValue(sheet.value + (s === 'up' ? 0.1 : -0.1)); const inp = sbody.querySelector('.num'); if (inp) inp.value = nf1.format(sheet.value) }
    else if (s === 'del') {
      if (sheet.mode === 'goal') { const old = goal; goal = null; saveSettings(); closeSheet(); renderAll(false); toast('Goal removed', () => { goal = old; saveSettings(); renderAll(false) }); return }
      const old = entries.get(sheet.d)
      if (!old) return closeSheet()
      entries.delete(sheet.d); closeSheet(); renderAll(false)
      del(old.d)
      toast(`Deleted ${dayLabel(old.d).toLowerCase() === 'today' ? 'today’s' : fmtMonD.format(parseKey(old.d))} weigh-in`, async () => { entries.set(old.d, old); renderAll(false); await put(old) })
    } else if (s === 'save') {
      const [a, z] = RANGE()
      if (sheet.bad || !(sheet.value >= a && sheet.value <= z)) { sbody.querySelector('.serr').textContent = `Enter a weight between ${a} and ${z} ${unit}`; return }
      const kg = fromU(sheet.value)
      const rect = b.getBoundingClientRect(), ar = app.getBoundingClientRect()
      const bx = rect.left - ar.left + rect.width / 2, by = rect.top - ar.top
      if (sheet.mode === 'goal') {
        const first = goal == null
        goal = kg; saveSettings(); closeSheet(); renderAll(false)
        toast(first ? `Goal set: ${fmtW(goal)} ${unit}` : `Goal updated to ${fmtW(goal)} ${unit}`)
        return
      }
      const beforeGoal = goalInfo()
      const prior = series.filter((x) => x.d >= shiftKey(sheet.d, -30) && x.d !== sheet.d)
      const e = { d: sheet.d, kg, at: Date.now() }
      entries.set(e.d, e)
      let clearedEx = false
      if (exOn) { // your first real weigh-in: the examples step aside so the trend is yours alone
        for (const x of [...entries.values()]) if (x.sample) entries.delete(x.d)
        exOn = false; saveMeta(); clearedEx = true
        if (goal === EX_GOAL) { goal = null; saveSettings() }
      }
      const isToday = sheet.d === today
      closeSheet()
      renderAll(false)
      const tw = scroller.querySelector('.tw'); if (tw) { tw.classList.remove('pop'); void tw.offsetWidth; tw.classList.add('pop') }
      const afterGoal = goalInfo()
      const ok = await put(e)
      if (!ok) return
      if (clearedEx) toast('Saved — examples cleared, this trend is yours')
      else if (afterGoal?.reached && beforeGoal && !beforeGoal.reached) { burst(bx, by, true); toast('Goal reached — your trend crossed the line') }
      else if (goal != null && prior.length >= 5 && (losing() ? kg < Math.min(...prior.map((x) => x.kg)) : kg > Math.max(...prior.map((x) => x.kg)))) { burst(bx, by, false); toast(losing() ? 'New 30-day low' : 'New 30-day high') }
      else toast(isToday ? 'Today’s weigh-in saved' : `Saved for ${fmtMonD.format(parseKey(e.d))}`)
    }
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar or the sheet header (the tape owns its own drags)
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
  let tick = 0, lastDay = ''
  function startTick() {
    clearInterval(tick)
    lastDay = todayKey()
    tick = setInterval(() => { if (ctx.paused) return; const k = todayKey(); if (k !== lastDay) { lastDay = k; if (!sheet && loaded) renderAll(false) } }, 60000)
  }
  startTick()
  cleanups.push(() => clearInterval(tick))
  const offPause = ctx.onPause?.(() => { clearInterval(tick); tick = 0; cancelAnimationFrame(raf); raf = 0 })
  const offResume = ctx.onResume?.(() => { startTick(); if (loaded && todayKey() !== today && !sheet) renderAll(false); kick() })
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); if (loaded) renderAll(false); if (sheet) paintTape() })
  cleanups.push(() => { try { offPause?.() } catch {} try { offResume?.() } catch {} try { offTheme?.() } catch {} })

  // ───────────────────────── go ─────────────────────────
  await load()
}
