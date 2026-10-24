// nexow:mobile-ready
// Fear & Greed — the crypto market's mood on one dial. Live Crypto Fear & Greed Index from
// alternative.me (keyless, via ctx.data.http): a segmented 240° dial with today's reading,
// yesterday / last week / last month, a 30-day mood calendar, a trend chart (30D · 90D · 1Y · All)
// you can scrub with a finger, range stats (average, high, low, days per zone, percentile), and
// "Your read": log how YOU feel about the market each day and see it against the crowd.
//
// DATA   GET https://api.alternative.me/fng/?limit=400   ({ data: [{ value, value_classification,
//        timestamp (unix s, 00:00 UTC), time_until_update? }], metadata: { error } }), newest first.
//        "All" lazily loads ?limit=0 (every day since Feb 2018). A new reading lands at 00:00 UTC.
//        Zones (alternative.me): 0–25 Extreme Fear · 26–46 Fear · 47–54 Neutral · 55–75 Greed · 76–100 Extreme Greed.
//
// STORAGE ctx.store — one key per day the user logs a read (merge-friendly):
//          read:<YYYY-MM-DD index day, UTC> -> { d, v: 0..100, at: ms }
//        ctx.state — UI prefs + a tiny offline cache (bounded):
//          range ('30'|'90'|'365'|'all'), seen: { k: index day key, v }, cache: { at, rows: [[ts, v]…≤40] }
//
// Nothing invented is ever shown as live: when the network fails the widget shows the last real
// readings it saved (labelled "Offline") or an error with Retry; the optional sample preview is
// generated on the device and carries a permanent "Sample data — not live" banner.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('fgx')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  let alive = true
  ctx.onCleanup(() => { alive = false; cleanups.forEach((f) => { try { f() } catch {} }) })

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
  const rgba = (h, a) => { const c = hexRgb(h) || [128, 128, 128]; return `rgba(${c[0]},${c[1]},${c[2]},${a})` }
  let dark = false
  let P = {}
  const ZN = ['Extreme Fear', 'Fear', 'Neutral', 'Greed', 'Extreme Greed']
  const ZS = ['Extreme fear', 'Fear', 'Neutral', 'Greed', 'Extreme greed']
  const ZB = [[0, 25], [26, 46], [47, 54], [55, 75], [76, 100]]
  const zoneOf = (v) => (v <= 25 ? 0 : v <= 46 ? 1 : v <= 54 ? 2 : v <= 75 ? 3 : 4)
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: an ink-violet UI accent that sits OUTSIDE the red→green mood spectrum,
    // so chrome never reads as data.
    const ac = dark ? '#a796ff' : '#5b3fe6'
    const bg = dark ? mix(bg0, '#0e0b1a', 0.6) : mix(bg0, '#f0eef7', 0.85)
    const sf = dark ? mix(bg, '#ffffff', 0.05) : '#ffffff'
    const zones = dark ? ['#ff5f5f', '#ff9a4a', '#f2c641', '#9cd65a', '#35d08b'] : ['#d93a3f', '#e8742a', '#d29c08', '#5ea52a', '#13945a']
    P = { ac, tx, bg, sf, zones, mu: mix(tx, bg, dark ? 0.42 : 0.4), hair: dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#1d1640', 0.09), grid: dark ? mix(bg, tx, 0.1) : mix('#ffffff', '#1d1640', 0.08), sf2: dark ? mix(bg, '#ffffff', 0.09) : mix('#ffffff', '#5b3fe6', 0.06) }
    const v = {
      '--bg': bg, '--sf': sf, '--sf2': P.sf2, '--tx': tx, '--mu': P.mu, '--hair': P.hair, '--ac': ac,
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.1),
      '--ac-ink': dark ? '#140c33' : '#ffffff',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(29,22,64,.05), 0 10px 28px rgba(29,22,64,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.1)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(20,14,46,.34)',
      '--spec': `linear-gradient(90deg,${zones[0]},${zones[1]} 30%,${zones[2]} 50%,${zones[3]} 70%,${zones[4]})`
    }
    zones.forEach((z, i) => { v['--z' + i] = z })
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }
  // Continuous colour along the spectrum (zone colours pinned at each zone's middle).
  const STOPS = [12, 36, 50, 65, 88]
  function colorAt(v) {
    const z = P.zones
    if (v <= STOPS[0]) return z[0]
    for (let i = 1; i < STOPS.length; i++) if (v <= STOPS[i]) return mix(z[i - 1], z[i], (v - STOPS[i - 1]) / (STOPS[i] - STOPS[i - 1]))
    return z[4]
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const DAY = 86400
  const pad = (n) => String(n).padStart(2, '0')
  const utcKey = (ts) => { const d = new Date(ts * 1000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` }
  // Reads are keyed by the index day (UTC), so a read always pairs with the reading it is compared to.
  const todayKey = () => utcKey(Date.now() / 1000)
  const F = (o) => new Intl.DateTimeFormat(LOC, { timeZone: 'UTC', ...o })
  const fDay = F({ weekday: 'short', month: 'short', day: 'numeric' })
  const fMD = F({ month: 'short', day: 'numeric' })
  const fMDY = F({ month: 'short', day: 'numeric', year: 'numeric' })
  const fMon = F({ month: 'short' })
  const fMonY = { format: (d) => `${fMon.format(d)} ’${String(d.getUTCFullYear()).slice(2)}` }
  const fYear = F({ year: 'numeric' })
  const fMDy = { format: (d) => `${fMD.format(d)} ’${String(d.getUTCFullYear()).slice(2)}` }
  const fD = F({ day: 'numeric' })
  const fWd1 = F({ weekday: 'narrow' })
  const pct = new Intl.NumberFormat(LOC, { style: 'percent', maximumFractionDigits: 0 })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`; const h = Math.round(m / 60); if (h < 36) return `${h} h ago`; return `${Math.round(h / 24)} days ago` }
  const signed = (n) => (n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '±0')
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.1"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5M4 13a8 8 0 0 0 14.6 4.5"/><path d="M5 3v4h4M19 21v-4h-4"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    wifi: '<path d="M4 9.5a12 12 0 0 1 16 0M7 13a7.5 7.5 0 0 1 10 0M10.2 16.4a3 3 0 0 1 3.6 0"/><path d="M3 3l18 18"/>',
    user: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5 20c1.2-3.6 4-5.2 7-5.2s5.8 1.6 7 5.2"/>',
    flask: '<path d="M9.5 3.5h5M10.5 3.5v5.2L5.4 18a2 2 0 0 0 1.8 2.9h9.6a2 2 0 0 0 1.8-2.9l-5.1-9.3V3.5"/><path d="M7.6 14.5h8.8"/>'
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'fg-app'
  app.innerHTML = `
<style>
#root.fgx{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.fgx>#fg-app{overflow:hidden!important;min-height:0}
#fg-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#fg-app *{box-sizing:border-box}
#root #fg-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s,background-color .2s,color .2s}
#root #fg-app svg,#root #fg-app canvas{max-height:none!important;max-width:none!important}
#root #fg-app :is(h1,h2,h3,p,label,li){overflow-wrap:normal}
#root #fg-app :is(.ib,.seg button,.cmp,.cta,.ghost,.day,.mini):active{transform:scale(.955)}
#fg-app .ic{width:20px;height:20px;flex:none}
#fg-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#fg-app .hd{display:flex;align-items:center;gap:8px;padding:2px 2px 0}
#fg-app .hd .t{flex:1;min-width:0}
#fg-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:visible}
#fg-app .eyebrow .live{width:7px;height:7px;border-radius:50%;background:var(--z4);box-shadow:0 0 0 3px color-mix(in srgb,var(--z4) 22%,transparent);animation:fg-pulse 2.4s ease-in-out infinite}
#fg-app .eyebrow .live.off{background:var(--mu);box-shadow:none;animation:none}
#fg-app h1{margin:2px 0 0;font-size:clamp(24px,7.4vw,30px);line-height:1.06;font-weight:850;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #fg-app .ib{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf);color:var(--tx);box-shadow:var(--shadow);border:var(--border);flex:none}
#fg-app .ib.spin .ic{animation:fg-spin .8s linear infinite}
#fg-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:9px 9px 9px 13px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:650;animation:fg-in .4s both}
#fg-app .banner .ic{color:var(--ac);width:18px;height:18px}
#fg-app .banner span{flex:1;min-width:0;line-height:1.3}
#root #fg-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none;box-shadow:var(--shadow)}
/* hero dial */
#fg-app .hero{position:relative;margin-top:12px;padding:10px 12px 14px;border-radius:28px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;text-align:center;animation:fg-in .5s both}
#fg-app .hero .glow{position:absolute;left:50%;top:-30px;width:420px;height:330px;transform:translateX(-50%);border-radius:50%;background:radial-gradient(closest-side,var(--glow,transparent),transparent 72%);opacity:.9;pointer-events:none;transition:background .6s}
#fg-app .dial{position:relative;display:block;width:min(318px,100%);height:auto;margin:0 auto;overflow:visible}
#fg-app .dial text{font-family:inherit}
#fg-app .dial .num{font-size:66px;font-weight:850;letter-spacing:-3px;fill:var(--tx)}
#fg-app .dial .cls{font-size:16px;font-weight:800;letter-spacing:.2px}
#fg-app .dial .lab{font-size:10.5px;font-weight:700;fill:var(--mu)}
#fg-app .dial .tk{stroke:var(--hair);stroke-width:2;stroke-linecap:round}
#fg-app .meta{position:relative;display:flex;justify-content:center;align-items:center;gap:8px;flex-wrap:wrap;margin-top:-4px}
#fg-app .chip{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 11px;border-radius:14px;background:var(--sf2);font-size:13px;font-weight:750;white-space:nowrap}
#fg-app .chip .ic{width:14px;height:14px}
#fg-app .sub{position:relative;margin-top:8px;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fg-app .sub b{color:var(--tx);font-weight:750}
/* comparisons */
#fg-app .cmps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:10px}
#root #fg-app .cmp{display:block;text-align:left;padding:11px 11px 10px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0;white-space:normal;animation:fg-in .5s both}
#fg-app .cmp .k{display:block;font-size:11px;font-weight:750;letter-spacing:.02em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fg-app .cmp .v{display:flex;align-items:baseline;gap:5px;margin-top:4px}
#fg-app .cmp .v b{font-size:25px;font-weight:850;letter-spacing:-.03em;line-height:1}
#fg-app .cmp .v em{font-style:normal;font-size:12px;font-weight:750;color:var(--mu);white-space:nowrap}
#fg-app .cmp .z{display:block;margin-top:5px;font-size:12px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fg-app .cmp .bar{display:block;position:relative;height:5px;margin-top:7px;border-radius:3px;background:var(--spec);opacity:.9}
#fg-app .cmp .bar i{position:absolute;top:-3px;width:11px;height:11px;margin-left:-5.5px;border-radius:50%;background:var(--sf);border:2.5px solid var(--tx)}
/* cards */
#fg-app .card{margin-top:12px;padding:14px 14px 12px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:fg-in .5s both}
#fg-app .ch{display:flex;align-items:center;gap:10px;min-height:32px}
#fg-app .ch h3{flex:1;min-width:0;margin:0;font-size:17px;font-weight:800;letter-spacing:-.012em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fg-app .ch small{font-size:12.5px;font-weight:650;color:var(--mu);white-space:nowrap}
#fg-app .hint{margin:3px 0 0;font-size:13px;color:var(--mu);font-weight:550;line-height:1.38}
/* your read */
#fg-app .rd{position:relative;margin:34px 6px 0;height:44px;touch-action:none;cursor:pointer}
#fg-app .rd .trk{position:absolute;left:0;right:0;top:15px;height:14px;border-radius:7px;background:var(--spec)}
#fg-app .rd .crowd{position:absolute;top:-25px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;font-size:11px;font-weight:800;color:var(--mu);white-space:nowrap;pointer-events:none;transition:left .3s}
#fg-app .rd .crowd i{width:2px;height:10px;margin-top:2px;border-radius:1px;background:var(--mu)}
#fg-app .rd .th{position:absolute;top:6px;width:32px;height:32px;margin-left:-16px;border-radius:50%;background:var(--sf);border:4px solid var(--tx);box-shadow:0 3px 10px rgba(0,0,0,.22);pointer-events:none}
#fg-app .rd .th::after{content:"";position:absolute;inset:5px;border-radius:50%;background:var(--thc,var(--ac))}
#fg-app .rd.ease .th{transition:left .35s cubic-bezier(.3,1.3,.5,1)}
#fg-app .rdv{display:flex;align-items:baseline;justify-content:center;gap:8px;margin-top:6px;min-height:34px}
#fg-app .rdv b{font-size:30px;font-weight:850;letter-spacing:-.03em;line-height:1}
#fg-app .rdv span{font-size:15px;font-weight:800}
#fg-app .rdacts{display:flex;gap:8px;margin-top:10px}
#root #fg-app .cta{flex:1;height:48px;border-radius:24px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:15.5px;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 30%,transparent)}
#root #fg-app .cta.alt{flex:none;padding:0 18px;background:var(--sf2);color:var(--ac);box-shadow:none}
#fg-app .vs{margin-top:10px;padding:11px 13px;border-radius:16px;background:var(--sf2);font-size:13.5px;font-weight:600;line-height:1.4}
#fg-app .vs b{font-weight:800}
#fg-app .rstat{display:flex;gap:4px 14px;margin-top:9px;font-size:12.5px;color:var(--mu);font-weight:650;flex-wrap:wrap}
#fg-app .rstat b{color:var(--tx);font-weight:800}
/* calendar */
#fg-app .wd{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:5px;margin-top:10px;font-size:11px;font-weight:750;color:var(--mu);text-align:center}
#fg-app .cal{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:5px;margin-top:5px}
#root #fg-app .day{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;height:46px;border-radius:13px;background:color-mix(in srgb,var(--c) var(--a,22%),var(--sf));color:var(--tx);line-height:1;animation:fg-pop .42s both}
#fg-app .day b{font-size:15.5px;font-weight:850;letter-spacing:-.02em}
#fg-app .day small{margin-top:3px;font-size:9.5px;font-weight:750;color:var(--mu)}
#fg-app .day.today{box-shadow:inset 0 0 0 2px var(--c)}
#root #fg-app .day.sel{background:var(--c);color:var(--ink)}
#fg-app .day.sel small{color:var(--ink);opacity:.8}
#fg-app .day.me::after{content:"";position:absolute;bottom:5px;right:5px;width:6px;height:6px;border-radius:50%;background:var(--ac);box-shadow:0 0 0 1.5px var(--sf)}
#fg-app .day.pad{visibility:hidden;animation:none}
#fg-app .readout{display:flex;align-items:center;gap:8px;min-height:36px;margin-top:8px;padding:6px 10px;border-radius:14px;background:var(--sf2);font-size:13.5px;font-weight:650}
#fg-app .readout .dt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--mu)}
#fg-app .readout .dt b{color:var(--tx);font-weight:800}
#fg-app .readout .vl{display:flex;align-items:center;gap:6px;white-space:nowrap;font-weight:800}
#fg-app .dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--c);flex:none}
#fg-app .me-tag{color:var(--ac);font-weight:800}
/* distribution */
#fg-app .dist{display:flex;height:12px;gap:2px;margin-top:14px;border-radius:6px;overflow:hidden}
#fg-app .dist i{display:block;height:100%;background:var(--c);transform-origin:left;animation:fg-grow .8s cubic-bezier(.2,.8,.2,1) both}
#fg-app .lg{display:grid;grid-template-columns:1fr 1fr;gap:5px 14px;margin-top:9px;font-size:12.5px;font-weight:650;color:var(--mu)}
#fg-app .lg span{display:flex;align-items:center;gap:7px;white-space:nowrap;min-width:0}
#fg-app .lg span em{margin-left:auto;font-style:normal;color:var(--tx);font-weight:800}
/* chart */
#fg-app .seg{display:flex;padding:3px;border-radius:14px;background:var(--sf2);flex:none}
#root #fg-app .seg button{height:30px;padding:0 9px;border-radius:11px;font-size:12.5px;font-weight:800;color:var(--mu)}
#root #fg-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(20,14,46,.14)}
#fg-app .cbox{position:relative;height:190px;margin-top:8px;touch-action:pan-y}
#fg-app .cbox canvas{display:block;position:absolute;left:0;top:0}
#fg-app .cbox .msg{position:absolute;inset:0;display:grid;place-items:center;text-align:center;color:var(--mu);font-size:14px;font-weight:650;padding:0 24px}
#fg-app .stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:12px}
#fg-app .st{padding:10px 11px;border-radius:16px;background:var(--sf2);min-width:0}
#fg-app .st .k{display:block;font-size:11px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#fg-app .st .v{display:flex;align-items:center;gap:6px;margin-top:3px;font-size:21px;font-weight:850;letter-spacing:-.02em}
#fg-app .st .s{display:block;margin-top:1px;font-size:11.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fg-app .ins{margin-top:10px;font-size:13px;line-height:1.45;color:var(--mu);font-weight:600}
#fg-app .ins b{color:var(--tx);font-weight:800}
#fg-app .note{margin:16px 8px 0;font-size:11.5px;color:var(--mu);text-align:center;line-height:1.5}
/* skeleton + error */
#fg-app .sk{background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 35%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:fg-sh 1.3s linear infinite;border-radius:12px}
#fg-app .err{margin-top:28px;padding:26px 20px 22px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;animation:fg-in .4s both}
#fg-app .err .art{width:64px;height:64px;margin:0 auto 10px;border-radius:22px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac)}
#fg-app .err .art .ic{width:30px;height:30px}
#fg-app .err h2{margin:0;font-size:20px;font-weight:850}
#fg-app .err p{margin:6px auto 16px;max-width:290px;color:var(--mu);font-size:14px;line-height:1.42}
#fg-app .err .acts{display:flex;flex-direction:column;gap:8px;max-width:280px;margin:0 auto}
#root #fg-app .err .cta{flex:none;height:48px;width:100%}
/* sheet */
#fg-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important}
#fg-app .layer.show{display:block}
#fg-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#fg-app .layer.open .scrim{opacity:1}
#root #fg-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:90%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--sf);box-shadow:0 -10px 40px rgba(20,14,46,.24);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);max-width:none!important}
#root #fg-app .layer.open .panel{transform:translateY(0)}
#root #fg-app .panel.drag{transition:none}
#fg-app .grab{display:grid;place-items:center;height:24px;flex:none;touch-action:none;cursor:grab}
#fg-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#fg-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 20px max(20px,env(safe-area-inset-bottom))}
#fg-app .shd{display:flex;align-items:center;gap:10px;padding:0 0 4px}
#fg-app .shd b{flex:1;font-size:21px;font-weight:850;letter-spacing:-.015em}
#root #fg-app .shd .ib{box-shadow:none;background:var(--sf2)}
#fg-app .sbody p{margin:6px 0 0;font-size:14px;line-height:1.5;color:var(--mu)}
#fg-app .sbody h4{margin:18px 0 8px;font-size:12px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#fg-app .wt{display:flex;align-items:center;gap:10px;padding:7px 0;font-size:14px;font-weight:650}
#fg-app .wt span{width:150px;flex:none;white-space:nowrap}
#fg-app .wt i{flex:1;height:8px;border-radius:4px;background:var(--sf2);overflow:hidden}
#fg-app .wt i u{display:block;height:100%;border-radius:4px;background:var(--ac)}
#fg-app .wt em{width:36px;text-align:right;font-style:normal;font-weight:800}
#fg-app .zr{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--hair);font-size:14px;font-weight:700}
#fg-app h4+.zr{border-top:0}
#fg-app .zr span{flex:1}
#fg-app .zr em{font-style:normal;color:var(--mu);font-weight:750}
/* toast + fx */
#root #fg-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:10px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:48px;border-radius:22px;background:#1b1340;color:#fff;border:1px solid rgba(255,255,255,.1);font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.3);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #fg-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#fg-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:6px}
#root #fg-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#c9bfff;font-weight:800}
#fg-app .toast.noact{padding-right:16px}
#fg-app .toast.noact button{display:none}
#fg-app .fx{position:absolute;left:0;top:0;pointer-events:none;z-index:25}
@keyframes fg-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes fg-pop{from{opacity:0;transform:scale(.7)}to{opacity:1;transform:none}}
@keyframes fg-grow{from{transform:scaleX(0)}to{transform:none}}
@keyframes fg-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes fg-spin{to{transform:rotate(360deg)}}
@keyframes fg-pulse{0%,100%{opacity:1}50%{opacity:.45}}
@media (prefers-reduced-motion:reduce){#fg-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"><div class="hd"><div class="t"><div class="eyebrow"><i class="live off"></i><span class="eb">Crypto sentiment</span></div><h1>Fear &amp; Greed</h1></div>
<button class="ib" data-act="info" aria-label="About the index">${ic(I.info)}</button><button class="ib" data-act="refresh" aria-label="Refresh">${ic(I.refresh)}</button></div>
<div class="body"></div></div>
<canvas class="fx" aria-hidden="true"></canvas>
<div class="layer" role="dialog" aria-modal="true" aria-label="About the Fear and Greed Index"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()
  const $ = (s) => app.querySelector(s)
  const body = $('.body'), scroller = $('.scroll'), fxc = $('.fx')
  const layer = $('.layer'), panel = $('.panel'), sbody = $('.sbody')

  // ───────────────────────── state ─────────────────────────
  const st0 = ctx.state || {}
  let range = ['30', '90', '365', 'all'].includes(st0.range) ? st0.range : '90'
  let rows = []            // ascending { ts, v, z, k }
  let allRows = null       // lazily loaded full history
  let allState = 'idle'    // idle | loading | error
  let mode = 'loading'     // loading | live | offline | sample | error
  let offlineAt = 0
  let errMsg = ''
  let loading = false
  let lastAttempt = 0
  let selKey = null        // day picked on the calendar
  let scrubI = -1          // chart scrub index
  const reads = new Map()  // index day key -> { d, v, at }
  let readsOk = true
  let draft = null         // value under the slider before logging (null = not touched)
  let editing = false
  let shown = null         // value currently drawn on the dial (tweened)
  let seenNote = null
  const seen0 = st0.seen && typeof st0.seen.v === 'number' ? st0.seen : null

  // ───────────────────────── tiny animation scheduler (one rAF loop) ─────────────────────────
  const tweens = new Set()
  const parts = []
  let raf = 0
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  cleanups.push(() => { cancelAnimationFrame(raf); timers.forEach(clearTimeout); timers.clear() })
  function tween(dur, step, ease, done) {
    if (reduced || dur <= 0) { step(1); done && done(); return }
    const t = { t0: performance.now(), dur, step, ease: ease || ((k) => 1 - Math.pow(1 - k, 3)), done }
    tweens.add(t)
    // Backstop: headless / throttled webviews may starve rAF — always land on the final frame.
    later(() => { if (tweens.has(t)) { tweens.delete(t); t.step(1); t.done && t.done() } }, dur + 120)
    kick()
  }
  function loop() {
    const now = performance.now()
    for (const t of [...tweens]) {
      const k = Math.min(1, (now - t.t0) / t.dur)
      t.step(t.ease(k))
      if (k >= 1) { tweens.delete(t); t.done && t.done() }
    }
    drawFx()
    raf = (tweens.size || parts.length) && !ctx.paused && alive ? requestAnimationFrame(loop) : 0
  }
  function kick() { if (!raf && !ctx.paused && alive) raf = requestAnimationFrame(loop) }
  const springOut = (k) => { const c = 1.25; return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2) }

  function burst(x, y, color) {
    if (reduced) return
    const cols = [color, P.ac, mix(color, '#ffffff', 0.4)]
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * Math.PI * 2, s = 2 + Math.random() * 4.5
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 2.5, r: 2 + Math.random() * 3, life: 1, c: cols[i % 3] })
    }
    kick()
  }
  function drawFx() {
    const g = fxc.getContext('2d')
    const w = app.clientWidth, h = app.clientHeight, dpr = Math.min(2, devicePixelRatio || 1)
    if (fxc.width !== Math.round(w * dpr) || fxc.height !== Math.round(h * dpr)) { fxc.width = Math.round(w * dpr); fxc.height = Math.round(h * dpr); fxc.style.width = w + 'px'; fxc.style.height = h + 'px' }
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, h)
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]
      p.x += p.vx; p.y += p.vy; p.vy += 0.22; p.vx *= 0.98; p.life -= 0.022
      if (p.life <= 0) { parts.splice(i, 1); continue }
      g.globalAlpha = Math.max(0, p.life)
      g.fillStyle = p.c
      g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill()
    }
    g.globalAlpha = 1
  }

  // ───────────────────────── toast ─────────────────────────
  const toastEl = $('.toast')
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.classList.toggle('noact', !undo)
    toastEl.classList.add('on')
    clearTimeout(toastT); timers.delete(toastT)
    toastT = later(() => toastEl.classList.remove('on'), undo ? 4200 : 2600)
  }

  // ───────────────────────── data ─────────────────────────
  const URL_RECENT = 'https://api.alternative.me/fng/?limit=400'
  const URL_ALL = 'https://api.alternative.me/fng/?limit=0'
  function parse(res) {
    if (!res || typeof res !== 'object') throw new Error('No response from alternative.me.')
    if (res.status && (res.status < 200 || res.status >= 300)) throw new Error(`alternative.me answered HTTP ${res.status}.`)
    let d = res.data
    if (!d && typeof res.text === 'string') { try { d = JSON.parse(res.text) } catch {} }
    if (d?.metadata?.error) throw new Error(String(d.metadata.error))
    const arr = Array.isArray(d?.data) ? d.data : []
    const seen = new Set(), out = []
    for (const r of arr) {
      const ts = Number(r?.timestamp), v = Math.round(Number(r?.value))
      if (!isFinite(ts) || !isFinite(v) || v < 0 || v > 100) continue
      const k = utcKey(ts)
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ ts, v, z: zoneOf(v), k })
    }
    out.sort((a, b) => a.ts - b.ts)
    return out
  }
  async function load(manual) {
    if (loading) return
    loading = true; lastAttempt = Date.now()
    setSpin(true)
    try {
      const res = await ctx.data.http({ url: URL_RECENT, cacheSeconds: manual ? 60 : 900, timeoutMs: 12000 })
      if (!alive) return
      const got = parse(res)
      if (!got.length) throw new Error('The index came back empty.')
      const wasLive = mode === 'live'
      const prevLast = rows.length && wasLive ? rows[rows.length - 1].k : null
      rows = got
      mode = 'live'; errMsg = ''
      saveCache()
      if (allRows) allRows = mergeRows(allRows, got)
      paint()
      if (manual) toast(!wasLive ? 'Live data loaded' : prevLast !== got[got.length - 1].k ? 'New reading is in' : 'Up to date')
    } catch (e) {
      if (!alive) return
      errMsg = e?.message || 'Could not reach alternative.me.'
      if (mode === 'live' || mode === 'offline') { if (manual) toast('Couldn’t refresh — ' + errMsg.replace(/\.$/, '')) }
      else {
        const c = st0.cache || ctx.state?.cache
        const cached = c && Array.isArray(c.rows) ? c.rows.map(([ts, v]) => ({ ts, v, z: zoneOf(v), k: utcKey(ts) })).filter((r) => isFinite(r.ts) && isFinite(r.v)) : []
        if (cached.length && mode !== 'sample') { rows = cached; mode = 'offline'; offlineAt = c.at || 0; paint() }
        else if (mode !== 'sample') { mode = 'error'; paint() }
      }
    } finally {
      loading = false
      setSpin(false)
    }
  }
  function mergeRows(a, b) {
    const m = new Map(a.map((r) => [r.k, r])); b.forEach((r) => m.set(r.k, r))
    return [...m.values()].sort((x, y) => x.ts - y.ts)
  }
  async function loadAll() {
    if (allState === 'loading' || allRows) return
    allState = 'loading'; paintChart()
    try {
      const res = await ctx.data.http({ url: URL_ALL, cacheSeconds: 3600, timeoutMs: 20000 })
      if (!alive) return
      const got = parse(res)
      if (!got.length) throw new Error('No history returned.')
      allRows = mergeRows(got, rows); allState = 'idle'
    } catch (e) { allState = 'error'; errMsg = e?.message || 'Could not load the full history.' }
    if (alive && range === 'all') paintRange()
  }
  function saveCache() {
    try { ctx.setState({ cache: { at: Date.now(), rows: rows.slice(-40).map((r) => [r.ts, r.v]) } }) } catch {}
  }
  function sampleRows() {
    // Deterministic, on-device sample — only ever shown under the "Sample data" banner.
    let s = 7; const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280 }
    const end = Math.floor(Date.now() / 1000 / DAY) * DAY, out = []
    let v = 48
    for (let i = 399; i >= 0; i--) {
      v += (rnd() - 0.5) * 11 + Math.sin(i / 23) * 1.6 + (50 - v) * 0.04
      v = clamp(v, 6, 94)
      const ts = end - i * DAY, iv = Math.round(v)
      out.push({ ts, v: iv, z: zoneOf(iv), k: utcKey(ts) })
    }
    return out
  }
  async function loadReads() {
    try {
      const list = await ctx.store.list()
      reads.clear()
      for (const it of list || []) {
        if (!String(it?.key || '').startsWith('read:')) continue
        const r = it.value
        if (r && typeof r.v === 'number' && /^\d{4}-\d{2}-\d{2}$/.test(r.d || '')) reads.set(r.d, { d: r.d, v: clamp(Math.round(r.v), 0, 100), at: r.at || 0 })
      }
      readsOk = true
    } catch { readsOk = false }
  }

  // ───────────────────────── derived ─────────────────────────
  const last = () => rows[rows.length - 1]
  function back(n) {
    const t = last(); if (!t) return null
    const target = t.ts - n * DAY
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].ts <= target + 3600) return rows[i]
    return null
  }
  function rangeRows() {
    const src = range === 'all' ? (allRows || rows) : rows
    if (range === 'all') return src
    const n = Number(range), t = last()
    return t ? src.filter((r) => r.ts > t.ts - n * DAY) : []
  }
  const rowByKey = (k) => rows.find((r) => r.k === k) || (allRows && allRows.find((r) => r.k === k)) || null

  // ───────────────────────── paint: shell per mode ─────────────────────────
  function setSpin(on) { const b = app.querySelector('[data-act=refresh]'); if (b) b.classList.toggle('spin', !!on) }
  function skeleton() {
    body.innerHTML = `<div class="hero" aria-busy="true"><div class="sk" style="width:250px;height:150px;margin:18px auto 10px;border-radius:125px 125px 30px 30px"></div><div class="sk" style="width:140px;height:20px;margin:0 auto 6px"></div><div class="sk" style="width:200px;height:14px;margin:8px auto 4px"></div></div>
<div class="cmps">${'<div class="cmp"><div class="sk" style="height:12px;width:70%"></div><div class="sk" style="height:24px;width:50%;margin-top:8px"></div><div class="sk" style="height:6px;margin-top:12px"></div></div>'.repeat(3)}</div>
<div class="card"><div class="sk" style="height:18px;width:40%"></div><div class="sk" style="height:120px;margin-top:12px"></div></div>`
  }
  function paintError() {
    body.innerHTML = `<div class="err"><div class="art">${ic(I.wifi)}</div><h2>Can’t reach the index</h2><p>${esc(errMsg || 'Could not reach alternative.me.')} Check your connection and try again.</p>
<div class="acts"><button class="cta" data-act="retry">Retry</button><button class="cta alt" data-act="sample">Preview with sample data</button></div></div>`
  }

  function paint() {
    const eb = app.querySelector('.eyebrow .live')
    eb.classList.toggle('off', mode !== 'live')
    app.querySelector('.eb').textContent = mode === 'sample' ? 'Sample preview' : mode === 'offline' ? 'Offline' : 'Crypto sentiment'
    if (mode === 'loading') return skeleton()
    if (mode === 'error') return paintError()
    const t = last()
    if (!t) { errMsg = 'The index came back empty.'; return paintError() }
    // "Since your last visit" — remembered per index day.
    if (mode === 'live') {
      if (seen0 && seen0.k && seen0.k !== t.k && seenNote == null) seenNote = { k: seen0.k, d: t.v - seen0.v }
      try { ctx.setState({ seen: { k: t.k, v: t.v } }) } catch {}
    }
    const banner = mode === 'sample'
      ? `<div class="banner">${ic(I.flask)}<span><b>Sample data — not live.</b> Generated on your device to preview the app.</span><button class="ghost" data-act="exit-sample">Go live</button></div>`
      : mode === 'offline'
        ? `<div class="banner">${ic(I.wifi)}<span>Offline — showing readings saved ${esc(ago(offlineAt))}.</span><button class="ghost" data-act="retry">Retry</button></div>`
        : ''
    const firstPaint = !body.querySelector('.hero .dial')
    body.innerHTML = `${banner}
<div class="hero"><div class="glow"></div><svg class="dial" viewBox="0 0 300 236" role="img"></svg><div class="meta"></div><div class="sub"></div></div>
<div class="cmps"></div>
<div class="card readcard"></div>
<div class="card calcard"><div class="ch"><h3>Last 30 days</h3><small class="calsub"></small></div><div class="wd"></div><div class="cal"></div><div class="readout calro"></div><div class="dist"></div><div class="lg"></div></div>
<div class="card chartcard"><div class="ch"><h3>Trend</h3><div class="seg" role="tablist">${[['30', '30D'], ['90', '90D'], ['365', '1Y'], ['all', 'All']].map(([k, l]) => `<button data-range="${k}" class="${k === range ? 'on' : ''}" role="tab" aria-selected="${k === range}">${l}</button>`).join('')}</div></div>
<div class="readout chro"></div><div class="cbox"><canvas aria-label="Fear and Greed history chart"></canvas></div><div class="stats"></div><div class="ins"></div></div>
<p class="note">Crypto Fear &amp; Greed Index by alternative.me — a new reading every day at 00:00 UTC. Sentiment, not financial advice.</p>`
    paintDial(firstPaint || shown == null)
    paintCmps()
    paintRead()
    paintCal()
    paintRange()
  }

  // ───────────────────────── dial ─────────────────────────
  const CX = 150, CY = 146, R = 116
  const ang = (v) => ((150 + (clamp(v, 0, 100) / 100) * 240) * Math.PI) / 180
  const pt = (v, r) => [CX + r * Math.cos(ang(v)), CY + r * Math.sin(ang(v))]
  function arc(v0, v1, r) {
    const [x0, y0] = pt(v0, r), [x1, y1] = pt(v1, r)
    const large = ((v1 - v0) / 100) * 240 > 180 ? 1 : 0
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`
  }
  let dialRefs = null
  function paintDial(animate) {
    const svg = body.querySelector('.dial'); if (!svg) return
    const t = last()
    const segs = ZB.map(([a, b], i) => {
      const s = i === 0 ? 0.6 : a - 0.5 + 1.3, e = i === 4 ? 99.4 : b + 0.5 - 1.3
      return `<path class="zg" data-z="${i}" d="${arc(s, e, R)}" stroke="${P.zones[i]}" stroke-width="22" stroke-linecap="round" fill="none" opacity="0"/><path class="zs" data-z="${i}" d="${arc(s, e, R)}" stroke="${P.zones[i]}" stroke-width="13" stroke-linecap="round" fill="none"/>`
    }).join('')
    let ticks = ''
    for (let i = 0; i <= 50; i++) {
      const v = i * 2, major = i % 5 === 0
      const [x0, y0] = pt(v, major ? 88 : 92), [x1, y1] = pt(v, 99)
      ticks += `<line class="tk" data-v="${v}" x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"${major ? ' stroke-width="2.6"' : ''}/>`
    }
    const labs = [0, 25, 50, 75, 100].map((v) => { const [x, y] = pt(v, 140); return `<text class="lab" x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle">${v}</text>` }).join('')
    svg.innerHTML = `${segs}${ticks}${labs}
<g class="puck"><circle r="15" fill="${P.sf}" stroke="${P.tx}" stroke-width="3.5"/><circle class="pc" r="8"/></g>
<path class="ptr" d="M0 -6 L7 0 L0 6 Z"/>
<text class="num" x="${CX}" y="${CY + 10}" text-anchor="middle">–</text>
<text class="cls" x="${CX}" y="${CY + 38}" text-anchor="middle"></text>
<text class="lab" x="${CX}" y="${CY + 60}" text-anchor="middle">out of 100</text>`
    svg.setAttribute('aria-label', `Fear and Greed Index ${t.v} out of 100, ${ZN[t.z]}`)
    dialRefs = { svg, num: svg.querySelector('.num'), cls: svg.querySelector('.cls'), puck: svg.querySelector('.puck'), pc: svg.querySelector('.pc'), ptr: svg.querySelector('.ptr'), ticks: [...svg.querySelectorAll('.tk')], zs: [...svg.querySelectorAll('.zs')], zg: [...svg.querySelectorAll('.zg')] }
    const target = t.v
    const from = animate ? 0 : (shown ?? target)
    setDial(from)
    if (from !== target) tween(animate ? 1400 : 700, (k) => setDial(from + (target - from) * k), springOut, () => setDial(target))
    // meta row
    const y = back(1)
    const d = y ? t.v - y.v : 0
    const meta = body.querySelector('.meta')
    let chips = y ? `<span class="chip" style="color:${d > 0 ? P.zones[4] : d < 0 ? P.zones[0] : P.mu}">${d > 0 ? ic(I.up) : d < 0 ? ic(I.down) : ''}${signed(d)} vs yesterday</span>` : ''
    if (seenNote && mode === 'live') chips += `<span class="chip">${seenNote.d >= 0 ? '▲' : '▼'} ${Math.abs(seenNote.d)} since your last visit</span>`
    meta.innerHTML = chips
    paintSub()
    const glow = body.querySelector('.hero .glow')
    if (glow) glow.style.setProperty('--glow', rgba(P.zones[t.z], dark ? 0.2 : 0.16))
  }
  function setDial(v) {
    if (!dialRefs) return
    shown = v
    const r = Math.round(clamp(v, 0, 100)), z = zoneOf(r), col = colorAt(clamp(v, 0, 100))
    dialRefs.num.textContent = String(r)
    dialRefs.cls.textContent = ZN[z]
    dialRefs.cls.setAttribute('fill', P.zones[z])
    const [px, py] = pt(v, R)
    dialRefs.puck.setAttribute('transform', `translate(${px.toFixed(2)} ${py.toFixed(2)})`)
    dialRefs.pc.setAttribute('fill', col)
    const [tx, ty] = pt(v, 82)
    dialRefs.ptr.setAttribute('transform', `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) rotate(${((ang(v) * 180) / Math.PI + 180).toFixed(1)})`)
    dialRefs.ptr.setAttribute('fill', col)
    for (const el of dialRefs.ticks) { const tv = Number(el.dataset.v); const on = tv <= v; el.style.stroke = on ? colorAt(tv) : ''; }
    dialRefs.zs.forEach((el, i) => el.setAttribute('opacity', i === z ? '1' : dark ? '0.34' : '0.3'))
    dialRefs.zg.forEach((el, i) => el.setAttribute('opacity', i === z ? (dark ? '0.22' : '0.16') : '0'))
  }
  function paintSub() {
    const el = body.querySelector('.hero .sub'); if (!el) return
    const t = last(); if (!t) return
    if (mode === 'sample') { el.innerHTML = `Sample reading for <b>${esc(fDay.format(new Date(t.ts * 1000)))}</b>`; return }
    const next = (t.ts + DAY) * 1000, left = next - Date.now()
    let nx
    if (left > 0) { const h = Math.floor(left / 3600e3), m = Math.floor((left % 3600e3) / 60e3); nx = `next in <b>${h ? h + 'h ' : ''}${pad(m)}m</b>` }
    else nx = '<b>new reading due</b>'
    el.innerHTML = `Reading for <b>${esc(fDay.format(new Date(t.ts * 1000)))}</b> · ${nx}`
  }

  // ───────────────────────── comparisons ─────────────────────────
  function paintCmps() {
    const el = body.querySelector('.cmps'); if (!el) return
    const t = last()
    const items = [['Yesterday', 1], ['Last week', 7], ['Last month', 30]]
    el.innerHTML = items.map(([lab, n], i) => {
      const r = back(n)
      if (!r) return `<div class="cmp" style="animation-delay:${60 + i * 50}ms"><span class="k">${lab}</span><span class="v"><b>–</b></span><span class="z" style="color:var(--mu)">No reading</span></div>`
      const d = t.v - r.v
      return `<button class="cmp" data-day="${r.k}" style="animation-delay:${60 + i * 50}ms" aria-label="${lab}: ${r.v}, ${ZN[r.z]}"><span class="k">${lab}</span><span class="v"><b>${r.v}</b><em style="color:${d > 0 ? P.zones[4] : d < 0 ? P.zones[0] : P.mu}" title="today vs then">${d === 0 ? '=' : (d > 0 ? '▲' : '▼') + Math.abs(d)}</em></span><span class="z" style="color:${P.zones[r.z]}">${ZN[r.z]}</span><span class="bar"><i style="left:${r.v}%"></i></span></button>`
    }).join('')
  }

  // ───────────────────────── your read ─────────────────────────
  function paintRead() {
    const el = body.querySelector('.readcard'); if (!el) return
    const t = last()
    const today = todayKey()
    const mine = reads.get(today)
    const showSlider = !mine || editing
    const v = draft ?? mine?.v ?? t.v
    const z = zoneOf(v)
    let html = `<div class="ch"><h3>Your read</h3><small>${reads.size ? `${reads.size} day${reads.size > 1 ? 's' : ''} logged` : 'Today'}</small></div>`
    if (showSlider) {
      html += `<p class="hint">${draft == null && !mine ? 'How do <b>you</b> feel about crypto today? Slide to your gut feeling, then log it — one tap a day.' : 'Slide to where your gut is. Left is fear, right is greed.'}</p>
<div class="rd" role="slider" tabindex="0" aria-label="Your read, 0 is extreme fear, 100 is extreme greed" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${v}"><div class="crowd" style="left:${t.v}%">Crowd ${t.v}<i></i></div><div class="trk"></div><div class="th" style="left:${v}%;--thc:${colorAt(v)}"></div></div>
<div class="rdv"><b>${v}</b><span style="color:${P.zones[z]}">${ZS[z]}</span></div>
<div class="rdacts">${editing ? '<button class="cta alt" data-act="cancel-read">Cancel</button>' : ''}${mode === 'sample' ? '<button class="cta" data-act="exit-sample">Go live to log your read</button>' : `<button class="cta" data-act="log">${mine ? 'Update my read' : 'Log my read'}</button>`}</div>`
      if (!readsOk) html += `<p class="hint" style="color:${P.zones[0]}">Your saved reads couldn’t load. New ones may not be saved.</p>`
    } else {
      const d = mine.v - t.v
      const mz = zoneOf(mine.v)
      const msg = Math.abs(d) <= 6 ? 'You’re <b>in step with the crowd</b> today.'
        : d < 0 ? `You’re <b>${Math.abs(d)} points more fearful</b> than the market.`
          : `You’re <b>${d} points greedier</b> than the market.`
      const contrarian = (mz <= 1 && t.z >= 3) || (mz >= 3 && t.z <= 1) ? ' A true contrarian call.' : ''
      html += `<div class="rd static" aria-hidden="true" style="pointer-events:none"><div class="crowd" style="left:${t.v}%">Crowd ${t.v}<i></i></div><div class="trk"></div><div class="th" style="left:${mine.v}%;--thc:${colorAt(mine.v)}"></div></div>
<div class="rdv"><b>${mine.v}</b><span style="color:${P.zones[mz]}">${ZS[mz]}</span></div>
<div class="vs">${msg}${contrarian}</div>`
      const st = readStats()
      if (st) html += `<div class="rstat"><span>Avg gap <b>${st.gap}</b></span><span>In step <b>${st.inStep}/${st.n}</b> days</span><span>You lean <b>${st.lean}</b></span></div>`
      html += `<div class="rdacts"><button class="cta alt" style="flex:1" data-act="edit-read">Change today’s read</button></div>`
    }
    el.innerHTML = html
    if (showSlider) wireSlider(el.querySelector('.rd'))
  }
  function readStats() {
    let n = 0, gap = 0, inStep = 0, sum = 0
    for (const r of reads.values()) {
      const row = rowByKey(r.d); if (!row) continue
      n++; const d = r.v - row.v; gap += Math.abs(d); sum += d; if (Math.abs(d) <= 6) inStep++
    }
    if (!n) return null
    const lean = sum / n
    return { n, inStep, gap: Math.round(gap / n), lean: Math.abs(lean) < 3 ? 'with the crowd' : lean < 0 ? 'fearful' : 'greedy' }
  }
  function wireSlider(rd) {
    if (!rd) return
    const th = rd.querySelector('.th'), out = rd.parentElement.querySelector('.rdv')
    const set = (v, ease) => {
      v = clamp(Math.round(v), 0, 100)
      draft = v
      rd.classList.toggle('ease', !!ease)
      th.style.left = v + '%'; th.style.setProperty('--thc', colorAt(v))
      rd.setAttribute('aria-valuenow', v)
      const z = zoneOf(v)
      out.innerHTML = `<b>${v}</b><span style="color:${P.zones[z]}">${ZS[z]}</span>`
    }
    const at = (e) => { const b = rd.getBoundingClientRect(); return ((e.clientX - b.left) / b.width) * 100 }
    let down = false
    rd.addEventListener('pointerdown', (e) => { down = true; try { rd.setPointerCapture(e.pointerId) } catch {} set(at(e), true); later(() => rd.classList.remove('ease'), 360) })
    rd.addEventListener('pointermove', (e) => { if (down) set(at(e), false) })
    const up = () => { down = false }
    rd.addEventListener('pointerup', up); rd.addEventListener('pointercancel', up)
    rd.addEventListener('keydown', (e) => {
      const v = draft ?? Number(rd.getAttribute('aria-valuenow'))
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { set(v - 1); e.preventDefault() }
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { set(v + 1); e.preventDefault() }
    })
  }
  async function logRead() {
    const t = last(); if (!t) return
    const d = todayKey()
    const old = reads.get(d) || null
    const v = clamp(Math.round(draft ?? old?.v ?? t.v), 0, 100)
    const rec = { d, v, at: Date.now() }
    reads.set(d, rec)
    const btn = body.querySelector('[data-act=log]')
    const b = btn ? btn.getBoundingClientRect() : null, ab = app.getBoundingClientRect()
    draft = null; editing = false
    paintRead(); paintCal(); paintChart()
    if (b) burst(b.left - ab.left + b.width / 2, b.top - ab.top, colorAt(v))
    try {
      await ctx.store.put('read:' + d, rec)
      toast(old ? 'Read updated' : 'Read logged', async () => {
        if (old) reads.set(d, old); else reads.delete(d)
        paintRead(); paintCal(); paintChart()
        try { if (old) await ctx.store.put('read:' + d, old); else await ctx.store.delete('read:' + d) } catch { toast('Couldn’t undo — try again') }
      })
    } catch {
      toast('Couldn’t save your read — check your connection')
    }
  }

  // ───────────────────────── 30-day calendar ─────────────────────────
  function paintCal() {
    const card = body.querySelector('.calcard'); if (!card) return
    const t = last()
    const days = rows.filter((r) => r.ts > t.ts - 30 * DAY)
    // Monday-first week grid, padded so weekdays line up.
    const first = new Date(days[0].ts * 1000)
    const lead = (first.getUTCDay() + 6) % 7
    const wd = []
    for (let i = 0; i < 7; i++) wd.push(fWd1.format(new Date(Date.UTC(2024, 0, 1 + i))))
    card.querySelector('.wd').innerHTML = wd.map((w) => `<span>${w}</span>`).join('')
    let h = '<span class="day pad"></span>'.repeat(lead)
    days.forEach((r, i) => {
      const me = reads.has(r.k)
      const a = [30, 24, 22, 24, 30][r.z]
      h += `<button class="day ${r.k === t.k ? 'today' : ''} ${r.k === selKey ? 'sel' : ''} ${me ? 'me' : ''}" data-day="${r.k}" style="--c:${P.zones[r.z]};--ink:${dark || r.z === 2 ? '#15110a' : '#ffffff'};--a:${dark ? a + 4 : a}%;animation-delay:${Math.min(i * 14, 420)}ms" aria-label="${esc(fDay.format(new Date(r.ts * 1000)))}: ${r.v}, ${ZN[r.z]}"><b>${r.v}</b><small>${fD.format(new Date(r.ts * 1000))}</small></button>`
    })
    card.querySelector('.cal').innerHTML = h
    const avg = Math.round(days.reduce((s, r) => s + r.v, 0) / days.length)
    card.querySelector('.calsub').textContent = `avg ${avg} · ${ZN[zoneOf(avg)]}`
    paintCalReadout()
    const cnt = [0, 0, 0, 0, 0]; days.forEach((r) => cnt[r.z]++)
    card.querySelector('.dist').innerHTML = cnt.map((c, i) => (c ? `<i style="flex:${c};--c:${P.zones[i]};animation-delay:${i * 60}ms" title="${ZN[i]}"></i>` : '')).join('')
    card.querySelector('.lg').innerHTML = cnt.map((c, i) => `<span><i class="dot" style="--c:${P.zones[i]}"></i>${ZN[i]}<em>${c}d</em></span>`).join('')
  }
  function paintCalReadout() {
    const el = body.querySelector('.calro'); if (!el) return
    const r = selKey ? rowByKey(selKey) : null
    if (!r) {
      const t = last()
      // Streak: consecutive days in today's zone.
      let n = 0
      for (let i = rows.length - 1; i >= 0 && rows[i].z === t.z; i--) n++
      el.innerHTML = `<span class="dt">Streak: <b>${n} day${n > 1 ? 's' : ''}</b> in ${ZN[t.z]}</span><span class="vl" style="color:var(--mu);font-weight:650">Tap a day</span>`
      return
    }
    const me = reads.get(r.k)
    el.innerHTML = `<span class="dt"><b>${esc(fDay.format(new Date(r.ts * 1000)))}</b>${me ? ` · <span class="me-tag">you ${me.v}</span>` : ''}</span><span class="vl"><i class="dot" style="--c:${P.zones[r.z]}"></i>${r.v} ${ZN[r.z]}</span>`
  }
  function selectDay(k) {
    selKey = selKey === k ? null : k
    body.querySelectorAll('.cal .day').forEach((b) => b.classList.toggle('sel', b.dataset.day === selKey))
    paintCalReadout()
  }

  // ───────────────────────── trend chart ─────────────────────────
  let chartRows = []
  function paintRange() {
    body.querySelectorAll('.seg button').forEach((b) => { const on = b.dataset.range === range; b.classList.toggle('on', on); b.setAttribute('aria-selected', on) })
    if (range === 'all' && !allRows && mode === 'live' && allState === 'idle') loadAll()
    chartRows = rangeRows()
    scrubI = -1
    paintChart(true)
    paintStats()
  }
  let chartAnim = 1
  function paintChart(animate) {
    const box = body.querySelector('.cbox'); if (!box) return
    const cv = box.querySelector('canvas')
    let msg = box.querySelector('.msg')
    const setMsg = (html) => { if (!msg) { msg = document.createElement('div'); msg.className = 'msg'; box.appendChild(msg) } msg.innerHTML = html }
    if (range === 'all' && !allRows && mode === 'live') {
      const ro = body.querySelector('.chro')
      if (allState === 'error') {
        setMsg(`<div>Couldn’t load the full history.<br><small>${esc(errMsg)}</small><br><button class="ghost" style="margin-top:12px" data-act="retry-all">Retry</button></div>`)
        if (ro) ro.innerHTML = '<span class="dt">Full history unavailable</span>'
      } else {
        setMsg('<div class="sk" style="position:absolute;inset:0"></div>')
        if (ro) ro.innerHTML = '<span class="dt">Loading every day since <b>Feb 2018</b>…</span>'
      }
      cv.style.visibility = 'hidden'
      return
    }
    if (msg) msg.remove()
    cv.style.visibility = ''
    if (animate && !reduced) { chartAnim = 0; tween(750, (k) => { chartAnim = k; drawChart() }) } else drawChart()
    paintChartReadout()
  }
  function geom() {
    const box = body.querySelector('.cbox')
    const W = box ? box.clientWidth : 300, H = 190
    return { W, H, l: 24, r: 4, t: 8, b: 22, pw: W - 28, ph: H - 30 }
  }
  function drawChart() {
    const box = body.querySelector('.cbox'); if (!box) return
    const cv = box.querySelector('canvas')
    const { W, H, l, t, pw, ph } = geom()
    const dpr = Math.min(3, devicePixelRatio || 1)
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr) }
    cv.style.width = W + 'px'; cv.style.height = H + 'px'
    const g = cv.getContext('2d')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    const data = chartRows, n = data.length
    const y = (v) => t + ((100 - v) / 100) * ph
    // zone bands
    ZB.forEach(([a, b], i) => { g.fillStyle = rgba(P.zones[i], dark ? 0.07 : 0.055); g.fillRect(l, y(b + (i === 4 ? 0 : 0.5)), pw, y(a - (i === 0 ? 0 : 0.5)) - y(b + (i === 4 ? 0 : 0.5))) })
    g.font = '600 10px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif'
    g.textAlign = 'right'; g.textBaseline = 'middle'
    for (const v of [0, 25, 50, 75, 100]) {
      g.fillStyle = P.mu; g.fillText(String(v), l - 6, y(v))
      if (v === 0 || v === 100) continue
      g.strokeStyle = P.grid; g.lineWidth = 1; g.setLineDash(v === 50 ? [] : [3, 4])
      g.beginPath(); g.moveTo(l, Math.round(y(v)) + 0.5); g.lineTo(l + pw, Math.round(y(v)) + 0.5); g.stroke()
    }
    g.setLineDash([])
    if (!n) return
    const step = pw / n
    const xc = (i) => l + step * (i + 0.5)
    const k = chartAnim
    const bars = n <= 100
    if (bars) {
      const bw = Math.max(1.5, Math.min(step * (n <= 31 ? 0.64 : 0.7), 14))
      data.forEach((r, i) => {
        const top = y(r.v * k), x = xc(i) - bw / 2, h = y(0) - top
        g.globalAlpha = scrubI >= 0 && scrubI !== i ? 0.32 : 1
        g.fillStyle = P.zones[r.z]
        const rr = Math.min(bw / 2, 4)
        g.beginPath()
        if (g.roundRect) g.roundRect(x, top, bw, Math.max(h, 1), [rr, rr, 1, 1]); else g.rect(x, top, bw, Math.max(h, 1))
        g.fill()
      })
      g.globalAlpha = 1
    } else {
      const grad = g.createLinearGradient(0, y(0), 0, y(100))
      STOPS.forEach((s, i) => grad.addColorStop(s / 100, P.zones[i]))
      const m = Math.max(1, Math.floor(n * k))
      g.beginPath()
      for (let i = 0; i < m; i++) { const X = xc(i), Y = y(data[i].v); i ? g.lineTo(X, Y) : g.moveTo(X, Y) }
      g.lineTo(xc(m - 1), y(0)); g.lineTo(xc(0), y(0)); g.closePath()
      g.globalAlpha = dark ? 0.22 : 0.18; g.fillStyle = grad; g.fill(); g.globalAlpha = 1
      g.beginPath()
      for (let i = 0; i < m; i++) { const X = xc(i), Y = y(data[i].v); i ? g.lineTo(X, Y) : g.moveTo(X, Y) }
      g.strokeStyle = grad; g.lineWidth = n > 800 ? 1.2 : 1.8; g.lineJoin = 'round'; g.stroke()
    }
    // your reads
    if (k >= 1 && reads.size && n <= 120) {
      data.forEach((r, i) => {
        const me = reads.get(r.k); if (!me) return
        g.beginPath(); g.arc(xc(i), y(me.v), n <= 31 ? 4 : 3, 0, Math.PI * 2)
        g.fillStyle = P.sf; g.fill(); g.lineWidth = 2.2; g.strokeStyle = P.ac; g.stroke()
      })
    }
    // x labels
    g.fillStyle = P.mu; g.textBaseline = 'alphabetic'
    const span = data[n - 1].ts - data[0].ts
    const fmt = span > 3 * 365 * DAY ? fYear : span > 200 * DAY ? fMonY : fMD
    const L = 4
    for (let j = 0; j < L; j++) {
      const i = Math.round((j / (L - 1)) * (n - 1))
      g.textAlign = j === 0 ? 'left' : j === L - 1 ? 'right' : 'center'
      g.fillText(fmt.format(new Date(data[i].ts * 1000)), j === 0 ? l : j === L - 1 ? l + pw : xc(i), H - 5)
    }
    // scrub
    if (scrubI >= 0 && scrubI < n) {
      const r = data[scrubI], X = xc(scrubI), Y = y(r.v)
      g.strokeStyle = P.tx; g.globalAlpha = 0.35; g.lineWidth = 1
      g.beginPath(); g.moveTo(Math.round(X) + 0.5, t); g.lineTo(Math.round(X) + 0.5, y(0)); g.stroke(); g.globalAlpha = 1
      g.beginPath(); g.arc(X, Y, 5.5, 0, Math.PI * 2); g.fillStyle = P.sf; g.fill(); g.lineWidth = 3; g.strokeStyle = colorAt(r.v); g.stroke()
    }
  }
  function paintChartReadout() {
    const el = body.querySelector('.chro'); if (!el) return
    const data = chartRows
    if (!data.length) { el.innerHTML = '<span class="dt">No readings in this range</span>'; return }
    if (scrubI >= 0 && data[scrubI]) {
      const r = data[scrubI], me = reads.get(r.k)
      el.innerHTML = `<span class="dt"><b>${esc((range === 'all' || range === '365' ? fMDy : me ? fMD : fDay).format(new Date(r.ts * 1000)))}</b>${me ? ` · <span class="me-tag">you ${me.v}</span>` : ''}</span><span class="vl"><i class="dot" style="--c:${P.zones[r.z]}"></i>${r.v} ${ZN[r.z]}</span>`
      return
    }
    const a = data[0], b = data[data.length - 1]
    const d = b.v - a.v
    el.innerHTML = `<span class="dt">Since <b>${esc(fMDY.format(new Date(a.ts * 1000)))}</b></span><span class="vl" style="color:${d > 0 ? P.zones[4] : d < 0 ? P.zones[0] : P.mu}">${signed(d)} pts</span>`
  }
  function paintStats() {
    const el = body.querySelector('.stats'), ins = body.querySelector('.ins'); if (!el) return
    const data = chartRows
    if (!data.length || (range === 'all' && !allRows && mode === 'live')) { el.innerHTML = ''; ins.innerHTML = ''; return }
    let hi = data[0], lo = data[0], sum = 0
    for (const r of data) { if (r.v > hi.v) hi = r; if (r.v < lo.v) lo = r; sum += r.v }
    const avg = Math.round(sum / data.length)
    const df = data.length > 100 ? fMDy : fMD
    const tile = (k, v, s) => `<div class="st"><span class="k">${k}</span><span class="v"><i class="dot" style="--c:${P.zones[zoneOf(v)]}"></i>${v}</span><span class="s">${s}</span></div>`
    el.innerHTML = tile('Average', avg, ZN[zoneOf(avg)]) + tile('High', hi.v, esc(df.format(new Date(hi.ts * 1000)))) + tile('Low', lo.v, esc(df.format(new Date(lo.ts * 1000))))
    const t = last()
    const below = data.filter((r) => r.v < t.v).length
    const fear = data.filter((r) => r.z <= 1).length, greed = data.filter((r) => r.z >= 3).length
    const spanD = Math.round((data[data.length - 1].ts - data[0].ts) / DAY) + 1
    const lab = range === 'all' ? `since ${fMonY.format(new Date(data[0].ts * 1000))}` : spanD < Number(range) - 2 ? `in the ${spanD} days on hand` : range === '365' ? 'in the past year' : `in the last ${range} days`
    ins.innerHTML = `Today’s <b>${t.v}</b> is higher than <b>${pct.format(below / data.length)}</b> of days ${lab}. Fear won <b>${fear}</b> days, greed <b>${greed}</b>.`
  }
  function wireChart() {
    // delegated: the chart box is re-created on every full paint
    let down = false
    const idxAt = (e) => {
      const box = body.querySelector('.cbox'); if (!box || !chartRows.length) return -1
      const b = box.getBoundingClientRect(), { l, pw } = geom()
      return clamp(Math.floor(((e.clientX - b.left - l) / pw) * chartRows.length), 0, chartRows.length - 1)
    }
    const move = (e) => { const i = idxAt(e); if (i !== scrubI && i >= 0) { scrubI = i; drawChart(); paintChartReadout() } }
    body.addEventListener('pointerdown', (e) => { if (!e.target.closest('.cbox canvas')) return; down = true; move(e) })
    body.addEventListener('pointermove', (e) => { if (down) move(e) })
    const end = () => { if (!down) return; down = false; later(() => { if (!down && scrubI >= 0) { scrubI = -1; drawChart(); paintChartReadout() } }, 2200) }
    body.addEventListener('pointerup', end); body.addEventListener('pointercancel', end)
  }

  // ───────────────────────── info sheet ─────────────────────────
  let closeT = 0
  function openInfo() {
    const W = [['Volatility', 25], ['Momentum & volume', 25], ['Social media', 15], ['Surveys', 15], ['Bitcoin dominance', 10], ['Search trends', 10]]
    sbody.innerHTML = `<div class="shd"><b>About the index</b><button class="ib" data-act="close" aria-label="Close">${ic(I.x)}</button></div>
<p>The Crypto Fear &amp; Greed Index condenses the market’s mood into one number from 0 to 100, published daily by alternative.me. Extreme fear can mean investors are too worried — sometimes a buying opportunity. Extreme greed can mean the market is due for a correction.</p>
<h4>What goes into it</h4>${W.map(([n, w]) => `<div class="wt"><span>${n}</span><i><u style="width:${w * 4}%"></u></i><em>${w}%</em></div>`).join('')}
<p style="font-size:12.5px">Weights as published by alternative.me (surveys are currently paused by the source). Bitcoin-led.</p>
<h4>Reading the dial</h4>${ZB.map(([a, b], i) => `<div class="zr"><i class="dot" style="--c:${P.zones[i]};width:12px;height:12px"></i><span>${ZN[i]}</span><em>${a}–${b}</em></div>`).join('')}
<h4>Your read</h4><p>Log your own gut feeling once a day. Your reads are saved privately in this widget and drawn on the chart as violet rings, so you can see whether you run with the crowd or against it.</p>`
    clearTimeout(closeT); timers.delete(closeT)
    layer.classList.add('show')
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
    later(() => layer.classList.add('open'), 40)
  }
  function closeInfo() {
    layer.classList.remove('open')
    panel.style.transform = ''
    closeT = later(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, 340)
  }
  {
    // swipe down to dismiss (from the grab handle, or from the top of the scrolled body)
    let y0 = null, dy = 0
    const start = (e) => { if (e.target.closest('.grab') || sbody.scrollTop <= 0) { y0 = e.clientY; dy = 0 } }
    panel.addEventListener('pointerdown', start)
    panel.addEventListener('pointermove', (e) => {
      if (y0 == null) return
      dy = Math.max(0, e.clientY - y0)
      if (dy > 6) { panel.classList.add('drag'); panel.style.transform = `translateY(${dy}px)` }
    })
    const end = () => { if (y0 == null) return; panel.classList.remove('drag'); if (dy > 90) closeInfo(); else panel.style.transform = ''; y0 = null }
    panel.addEventListener('pointerup', end); panel.addEventListener('pointercancel', end)
  }

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return
    const act = b.dataset.act
    if (b.dataset.range) { if (range !== b.dataset.range) { range = b.dataset.range; try { ctx.setState({ range }) } catch {} paintRange() } return }
    if (b.dataset.day) {
      if (b.classList.contains('cmp')) {
        selKey = null; selectDay(b.dataset.day)
        const cal = body.querySelector('.calcard'); if (cal) cal.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
      } else selectDay(b.dataset.day)
      return
    }
    if (act === 'refresh') { if (mode === 'sample') { rows = []; allRows = null; allState = 'idle'; mode = 'loading'; shown = null; paint() } load(true); return }
    if (act === 'retry') { if (mode === 'error') { mode = 'loading'; paint() } load(true); return }
    if (act === 'retry-all') { allState = 'idle'; loadAll(); return }
    if (act === 'sample') { rows = sampleRows(); allRows = rows; mode = 'sample'; shown = null; paint(); return }
    if (act === 'exit-sample') { rows = []; allRows = null; allState = 'idle'; mode = 'loading'; shown = null; paint(); load(true); return }
    if (act === 'info') { openInfo(); return }
    if (act === 'close') { closeInfo(); return }
    if (act === 'log') { logRead(); return }
    if (act === 'edit-read') { editing = true; draft = reads.get(todayKey())?.v ?? null; paintRead(); return }
    if (act === 'cancel-read') { editing = false; draft = null; paintRead(); return }
    if (act === 'undo') { toastEl.classList.remove('on'); const f = undoFn; undoFn = null; if (f) f(); return }
  })
  layer.querySelector('.scrim').addEventListener('click', closeInfo)
  wireChart()

  let lastW = 0
  const ro = new ResizeObserver(() => { const w = app.clientWidth; if (Math.abs(w - lastW) > 2) { lastW = w; if (mode !== 'loading' && mode !== 'error') drawChart() } })
  ro.observe(app)
  cleanups.push(() => ro.disconnect())

  // countdown + "new reading due" check; parked while paused
  let tick = 0
  function startTick() {
    clearInterval(tick)
    tick = setInterval(() => {
      if (ctx.paused || !alive) return
      paintSub()
      const t = last()
      if (mode === 'live' && t && Date.now() > (t.ts + DAY) * 1000 + 5 * 60e3 && Date.now() - lastAttempt > 10 * 60e3) load(false)
      if (mode === 'offline' && Date.now() - lastAttempt > 2 * 60e3) load(false)
    }, 30000)
  }
  cleanups.push(() => clearInterval(tick))
  const offP = ctx.onPause?.(() => { clearInterval(tick); cancelAnimationFrame(raf); raf = 0 })
  const offR = ctx.onResume?.(() => {
    startTick(); paintSub(); kick()
    if (Date.now() - lastAttempt > 10 * 60e3 && mode !== 'sample') load(false)
  })
  const offT = ctx.onThemeChange?.(() => {
    applyVars()
    if (mode === 'live' || mode === 'offline' || mode === 'sample') { const s = shown; paint(); if (s != null) setDial(last()?.v ?? s) }
  })
  cleanups.push(() => { [offP, offR, offT].forEach((f) => typeof f === 'function' && f()) })

  // ───────────────────────── boot ─────────────────────────
  skeleton()
  startTick()
  await loadReads()
  if (!alive) return
  await load(false)
}
