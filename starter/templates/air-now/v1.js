// nexow:mobile-ready
// Air Quality — live AQI, pollutants and the next 24 hours for your cities, from the
// Open-Meteo air-quality API (CAMS forecasts, keyless) read through ctx.data.http.
// City search via the Open-Meteo geocoding API (also keyless). The hero is a living
// "air sample": a canvas of drifting specks whose density follows the PM2.5 / PM10 load.
// Storage: one ctx.store key per saved place (`place:<id>` → { id, name, admin, country, cc,
// lat, lon, at, example }) and `meta` → { seeded }. UI prefs (selected place, US/EU scale,
// last reading of the selected place as an offline fallback) in ctx.state.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'aq'
  root.innerHTML = ''

  // ── Constants & helpers ───────────────────────────────────────────────────
  const LOC = 'en-US'
  const AQ = 'https://air-quality-api.open-meteo.com/v1/air-quality'
  const GEO = 'https://geocoding-api.open-meteo.com/v1/search'
  const MAX_PLACES = 12
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const nf0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const nf1 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1 })
  const HOUR_FMT = new Intl.DateTimeFormat(LOC, { hour: 'numeric', timeZone: 'UTC' })
  const WDAY_FMT = new Intl.DateTimeFormat(LOC, { weekday: 'short', timeZone: 'UTC' })
  const CLOCK_FMT = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  // Open-Meteo local times come as "2026-10-24T05:00" in the place's zone: read them as UTC
  // wall-clock so formatting shows the place's own hour, whatever the phone's zone.
  const wall = (s) => { const m = /^(\d+)-(\d+)-(\d+)T(\d+):(\d+)/.exec(s || ''); return m ? new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5])) : null }
  const hourLbl = (s) => { const d = wall(s); return d ? HOUR_FMT.format(d).replace(' ', ' ') : '' }
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    pulse: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
    win: '<rect x="4.5" y="3.5" width="15" height="17" rx="2"/><path d="M12 3.5v17M4.5 12h15"/>',
    mask: '<path d="M4 9.5c3-1.6 5.2-2.2 8-2.2s5 .6 8 2.2v3.2c0 3.2-4 5.3-8 5.3s-8-2.1-8-5.3z"/><path d="M8.5 11.5h7M9 14.2h6"/><path d="M4 10.5 2.5 9.5M20 10.5l1.5-1"/>',
    wind: '<path d="M3 8h10.5a2.5 2.5 0 1 0-2.5-2.5M3 12h15.5a2.5 2.5 0 1 1-2.5 2.5M3 16h7"/>',
    cloud: '<path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.4 4.4 0 0 0 7 18z"/><path d="M4 4l16 16"/>',
    sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18"/>'
  }

  // AQI scales. Each band: upper bound (inclusive), label, colour, short advice.
  const SCALES = {
    us: {
      name: 'US AQI', tag: 'US AQI', max: 500, key: 'us_aqi',
      bands: [
        { to: 50, label: 'Good', c: '#2db86e', tip: 'Clean air. A great time to be outside.' },
        { to: 100, label: 'Moderate', c: '#e8b520', tip: 'Acceptable. Unusually sensitive people may want to take it easier outdoors.' },
        { to: 150, label: 'Unhealthy for sensitive groups', short: 'Sensitive', c: '#f0802c', tip: 'Kids, older adults and anyone with asthma should cut back on long or intense outdoor activity.' },
        { to: 200, label: 'Unhealthy', c: '#e5484d', tip: 'Everyone may start to feel it. Keep outdoor exertion short.' },
        { to: 300, label: 'Very unhealthy', short: 'Very poor', c: '#8e4ec6', tip: 'Health alert. Avoid outdoor exertion and keep windows closed.' },
        { to: Infinity, label: 'Hazardous', c: '#8a1c3e', tip: 'Emergency conditions. Stay indoors and filter the air if you can.' }
      ],
      edges: [0, 50, 100, 150, 200, 300, 500]
    },
    eu: {
      name: 'European AQI', tag: 'EU AQI', max: 150, key: 'european_aqi',
      bands: [
        { to: 20, label: 'Good', c: '#2bb5c8', tip: 'Clean air. Enjoy your usual outdoor activities.' },
        { to: 40, label: 'Fair', c: '#3cb37f', tip: 'Fine for everyone. Enjoy your usual outdoor activities.' },
        { to: 60, label: 'Moderate', c: '#e3b52a', tip: 'Sensitive people may consider shortening intense outdoor activity.' },
        { to: 80, label: 'Poor', c: '#ee5d48', tip: 'Consider reducing intense activity outdoors, especially if you have symptoms.' },
        { to: 100, label: 'Very poor', c: '#b02a53', tip: 'Reduce physical activity outdoors. Sensitive groups should avoid it.' },
        { to: Infinity, label: 'Extremely poor', short: 'Extreme', c: '#7b2b8c', tip: 'Avoid outdoor activity. Keep windows closed.' }
      ],
      edges: [0, 20, 40, 60, 80, 100, 150]
    }
  }
  const bandIdx = (sc, v) => { const b = SCALES[sc].bands; for (let i = 0; i < b.length; i++) if (v <= b[i].to) return i; return b.length - 1 }
  const bandOf = (sc, v) => SCALES[sc].bands[bandIdx(sc, v)]
  // 0..1 position on the gauge: every band gets the same width, value interpolated inside it.
  const gaugePos = (sc, v) => {
    const e = SCALES[sc].edges; const n = e.length - 1
    for (let i = 0; i < n; i++) if (v <= e[i + 1]) return (i + clamp((v - e[i]) / (e[i + 1] - e[i]), 0, 1)) / n
    return 1
  }
  // What it means today, by band index 0..5 (shared wording for both scales).
  const TIPS = [
    [['pulse', 'Exercise', 'Ideal'], ['win', 'Windows', 'Open up'], ['mask', 'Mask', 'No need']],
    [['pulse', 'Exercise', 'Go for it'], ['win', 'Windows', 'Open'], ['mask', 'Mask', 'No need']],
    [['pulse', 'Exercise', 'Easy pace'], ['win', 'Windows', 'Air briefly'], ['mask', 'Mask', 'If sensitive']],
    [['pulse', 'Exercise', 'Short only'], ['win', 'Windows', 'Closed'], ['mask', 'Mask', 'Advised']],
    [['pulse', 'Exercise', 'Indoors'], ['win', 'Windows', 'Closed'], ['mask', 'Mask', 'Wear one']],
    [['pulse', 'Exercise', 'Avoid'], ['win', 'Windows', 'Sealed'], ['mask', 'Mask', 'N95']]
  ]

  const POLS = [
    { k: 'pm2_5', n: 'PM2.5', full: 'Fine particles', who: 15, whoTxt: '24-hour mean', us: 'us_aqi_pm2_5', eu: 'european_aqi_pm2_5',
      about: 'Particles under 2.5 µm, from traffic, wood burning, industry and wildfire smoke. Small enough to reach deep into the lungs and the bloodstream, which makes it the pollutant that matters most for health.' },
    { k: 'pm10', n: 'PM10', full: 'Coarse particles', who: 45, whoTxt: '24-hour mean', us: 'us_aqi_pm10', eu: 'european_aqi_pm10',
      about: 'Dust, pollen, sea salt and road or construction grit up to 10 µm. Irritates the nose, throat and airways, and rises on dry, windy days.' },
    { k: 'ozone', n: 'O₃', full: 'Ozone', who: 100, whoTxt: '8-hour mean', us: 'us_aqi_ozone', eu: 'european_aqi_ozone',
      about: 'Not emitted directly: sunlight cooks exhaust and industrial fumes into ozone. It peaks on hot, sunny afternoons, often downwind of cities, and can tighten the chest during exercise.' },
    { k: 'nitrogen_dioxide', n: 'NO₂', full: 'Nitrogen dioxide', who: 25, whoTxt: '24-hour mean', us: 'us_aqi_nitrogen_dioxide', eu: 'european_aqi_nitrogen_dioxide',
      about: 'Mostly from engines and gas burning, highest near busy roads at rush hour. It inflames the airways and helps form both ozone and fine particles.' },
    { k: 'sulphur_dioxide', n: 'SO₂', full: 'Sulfur dioxide', who: 40, whoTxt: '24-hour mean', us: 'us_aqi_sulphur_dioxide', eu: 'european_aqi_sulphur_dioxide',
      about: 'From burning coal and oil, shipping, smelters and volcanoes. Even short exposure can trigger wheezing, especially for people with asthma.' },
    { k: 'carbon_monoxide', n: 'CO', full: 'Carbon monoxide', who: 4000, whoTxt: '24-hour mean', us: 'us_aqi_carbon_monoxide', eu: null,
      about: 'An odourless gas from incomplete burning: traffic, stoves and fires. It lowers the oxygen your blood can carry. Outdoor levels are rarely a concern; indoor sources are the real risk.' }
  ]
  const CUR_VARS = ['us_aqi', 'european_aqi', 'pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide', 'sulphur_dioxide', 'carbon_monoxide', 'dust', 'uv_index',
    ...POLS.map((p) => p.us), ...POLS.map((p) => p.eu).filter(Boolean)]
  const HR_VARS = ['us_aqi', 'european_aqi', 'pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide', 'sulphur_dioxide', 'carbon_monoxide']

  // Example cities (coordinates as returned by the Open-Meteo geocoder) — real live data,
  // flagged `example` so they can be removed in one tap.
  const EXAMPLES = [
    { id: '5128581', name: 'New York', admin: 'New York', country: 'United States', cc: 'US', lat: 40.71427, lon: -74.00597 },
    { id: '1273294', name: 'Delhi', admin: 'Delhi', country: 'India', cc: 'IN', lat: 28.65195, lon: 77.23149 },
    { id: '2643743', name: 'London', admin: 'England', country: 'United Kingdom', cc: 'GB', lat: 51.50853, lon: -0.12574 },
    { id: '1850147', name: 'Tokyo', admin: 'Tokyo', country: 'Japan', cc: 'JP', lat: 35.6895, lon: 139.69171 },
    { id: '3530597', name: 'Mexico City', admin: 'Mexico City', country: 'Mexico', cc: 'MX', lat: 19.42847, lon: -99.12766 }
  ]

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  let scale = st.scale === 'eu' ? 'eu' : 'us'
  let selId = typeof st.sel === 'string' ? st.sel : null
  let places = [] // sorted by `at`
  let detail = null // { pid, d (api json), at (ms) }
  let detailState = 'loading' // loading | ok | error
  let detailErr = ''
  let stale = false
  let summaries = {} // pid -> { us, eu }
  let selHour = -1 // index in the 25-hour forecast, -1 = none
  let alive = true
  let loadSeq = 0
  let lastLoad = 0
  let shownAqi = null
  let storeErr = ''
  if (st.cache && st.cache.pid && st.cache.d) { detail = { pid: st.cache.pid, d: st.cache.d, at: st.cache.at || 0 }; }
  const savePrefs = () => { try { ctx.setState({ scale, sel: selId, cache: detail && detailState === 'ok' ? { pid: detail.pid, d: detail.d, at: detail.at } : (st.cache || null) }) } catch {} }
  const selPlace = () => places.find((p) => p.id === selId) || null

  // ── Timers + the single rAF loop (tweens + air-sample drift; idle when still) ──
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const clearTimers = () => { for (const t of timers) clearTimeout(t); timers.clear() }
  let poll = 0
  const tweens = new Map()
  let raf = 0
  let driftUntil = 0
  function loop(now) {
    raf = 0
    if (!alive || ctx.paused) return
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    const drifting = now < driftUntil
    if (drifting) stepAir(now)
    if (tweens.size || drifting) raf = requestAnimationFrame(loop)
  }
  const kick = () => { if (!raf && alive && !ctx.paused) raf = requestAnimationFrame(loop) }
  function tween(key, fromV, toV, apply, dur = 700) {
    if (reduced || ctx.paused || fromV == null || !Number.isFinite(fromV) || fromV === toV) { tweens.delete(key); apply(toV); return }
    tweens.set(key, { from: fromV, to: toV, apply, dur, start: 0 }); kick()
  }
  const flushTweens = () => { for (const t of tweens.values()) t.apply(t.to); tweens.clear() }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.aq{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.aq>#aq-app{overflow:hidden!important;overflow:clip!important;min-height:0}
#root.aq *{max-width:none!important;overflow-wrap:normal}
#root.aq svg,#root.aq canvas{max-height:none!important}
#root.aq button{min-width:0;min-height:0;overflow-wrap:normal;font-size:inherit}
#aq-app{--acc:#0a9fbf;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#aq-app.light{--page:color-mix(in srgb,var(--tbg) 90%,#cfeaf2);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(10,60,80,.06),0 10px 28px -12px rgba(10,60,80,.24);--accTx:#047e9a;--soft:color-mix(in srgb,var(--tx) 5%,transparent);--hair:color-mix(in srgb,var(--tx) 8%,transparent)}
#aq-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 90%,#8fdcef);--line:rgba(255,255,255,.08);--shadow:none;--accTx:#5fd3ec;--soft:rgba(255,255,255,.07);--hair:rgba(255,255,255,.08)}
#aq-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#aq-app button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#aq-app button:active{transform:scale(.96)}
#root.aq #aq-app .ib{width:44px;height:44px;min-height:44px;border-radius:14px;display:grid;place-items:center;color:var(--tx);flex:0 0 44px}
#aq-app .ib:active{background:var(--soft)}
#aq-app .spin svg{animation:aq-spin .9s linear infinite}
/* header */
#aq-app .top{display:flex;align-items:center;gap:6px;padding:12px 10px 2px 12px;flex:0 0 auto}
#root.aq #aq-app .where{flex:1;min-width:0;display:flex;align-items:center;gap:8px;min-height:52px;padding:4px 8px;border-radius:16px;text-align:left}
#aq-app .where:active{background:var(--soft)}
#aq-app .where .pinc{width:36px;height:36px;flex:0 0 36px;border-radius:12px;display:grid;place-items:center;color:#fff;background:var(--acc);box-shadow:0 4px 12px -4px color-mix(in srgb,var(--acc) 70%,transparent)}
#aq-app .where .wt{min-width:0;flex:1}
#aq-app .where h1{margin:0;font-size:22px;font-weight:800;letter-spacing:-.025em;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:4px}
#aq-app .where h1 .cv{opacity:.45;display:inline-flex;flex:0 0 auto}
#aq-app .where .sub{font-size:12.5px;font-weight:600;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:6px}
#aq-app .dot{width:7px;height:7px;border-radius:50%;flex:0 0 7px;background:#2db86e;box-shadow:0 0 0 3px rgba(45,184,110,.2)}
#aq-app .dot.off{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.22)}
#aq-app .dot.wait{background:color-mix(in srgb,var(--tx) 30%,transparent);box-shadow:none}
#aq-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:6px 16px max(24px,env(safe-area-inset-bottom))}
#aq-app .card{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);margin-bottom:14px}
/* place chips */
#aq-app .chips{display:flex;gap:8px;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;margin:0 -16px 12px;padding:2px 16px 4px;touch-action:pan-x pan-y}
#aq-app .chips::-webkit-scrollbar{display:none}
#root.aq #aq-app .chip{flex:0 0 auto;display:inline-flex;align-items:center;gap:8px;min-height:40px;padding:0 12px 0 10px;border-radius:999px;background:var(--card);box-shadow:var(--shadow);border:1px solid var(--line);font-size:14px;font-weight:700;white-space:nowrap}
#aq-app .chip .cd{width:10px;height:10px;border-radius:50%;background:var(--c,#999);flex:0 0 10px}
#aq-app .chip .cv{font-weight:800;color:color-mix(in srgb,var(--tx) 55%,transparent)}
#root.aq #aq-app .chip.on{background:var(--tx);color:var(--page);border-color:transparent}
#aq-app .chip.on .cv{color:color-mix(in srgb,var(--page) 70%,transparent)}
#root.aq #aq-app .chip.add{padding:0 14px 0 10px;color:var(--accTx);gap:5px}
/* example banner */
#aq-app .ex{display:flex;align-items:center;gap:10px;padding:10px 8px 10px 14px;border-radius:16px;margin-bottom:12px;background:color-mix(in srgb,var(--acc) 11%,transparent);font-size:13px;font-weight:600;line-height:1.35}
#aq-app .ex span{flex:1;min-width:0}
#aq-app .ex b{font-weight:800;color:var(--accTx)}
#root.aq #aq-app .ex button{min-height:36px;padding:0 12px;border-radius:11px;font-size:13.5px;font-weight:750;white-space:nowrap;color:var(--accTx);background:color-mix(in srgb,var(--acc) 14%,transparent)}
#aq-app .warn{display:flex;align-items:center;gap:10px;padding:10px 8px 10px 14px;border-radius:16px;margin-bottom:12px;background:rgba(245,158,11,.14);color:color-mix(in srgb,#b45309 70%,var(--tx));font-size:13px;font-weight:600}
#aq-app.dark .warn{color:#fcd34d}
#aq-app .warn span{flex:1;min-width:0}
#root.aq #aq-app .warn button{min-height:36px;padding:0 12px;border-radius:11px;font-size:13.5px;font-weight:750;background:rgba(245,158,11,.2);white-space:nowrap}
/* hero */
#aq-app .hero{position:relative;overflow:hidden;border-radius:26px;margin-bottom:14px;padding:16px 18px 16px;color:var(--htx);background:var(--hbg);box-shadow:var(--shadow);border:1px solid var(--line);transition:background .6s;touch-action:manipulation;isolation:isolate}
#aq-app.light .hero{--htx:#0f1d22;--hbg:radial-gradient(120% 90% at 85% 0%,color-mix(in srgb,var(--bc) 40%,#fff) 0%,color-mix(in srgb,var(--bc) 16%,#fff) 55%,color-mix(in srgb,var(--bc) 7%,#fff) 100%)}
#aq-app.dark .hero{--htx:#eef6f8;--hbg:radial-gradient(120% 90% at 85% 0%,color-mix(in srgb,var(--bc) 42%,#0b1013) 0%,color-mix(in srgb,var(--bc) 16%,#0b1013) 60%,color-mix(in srgb,var(--bc) 8%,#0b1013) 100%)}
#root.aq #aq-app .hero canvas.air{position:absolute;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;display:block}
#aq-app .hrow{display:flex;align-items:center;justify-content:space-between;gap:10px}
#aq-app .now{font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;opacity:.62;white-space:nowrap}
#aq-app .seg{display:flex;gap:2px;padding:3px;border-radius:12px;background:color-mix(in srgb,var(--htx) 8%,transparent);flex:0 0 auto}
#root.aq #aq-app .seg button{min-height:32px;padding:0 11px;border-radius:9px;font-size:13px;font-weight:750;white-space:nowrap;opacity:.6}
#aq-app .seg button.on{opacity:1;background:var(--card);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.14)}
#aq-app .big{display:flex;align-items:flex-end;gap:14px;margin:6px 0 2px}
#aq-app .big .v{font-size:92px;font-weight:800;letter-spacing:-.055em;line-height:.92;font-family:"SF Pro Rounded",-apple-system,BlinkMacSystemFont,system-ui,sans-serif}
#aq-app .big .lab{padding-bottom:9px;min-width:0}
#aq-app .big .cat{display:inline-flex;align-items:center;gap:6px;font-size:13.5px;font-weight:800;padding:5px 11px;border-radius:999px;color:#fff;background:var(--bc);box-shadow:0 4px 12px -4px color-mix(in srgb,var(--bc) 80%,transparent);white-space:nowrap}
#aq-app .big .main{font-size:13px;font-weight:650;opacity:.7;margin-top:7px;white-space:nowrap}
#aq-app .gauge{position:relative;height:30px;margin:14px 0 2px}
#aq-app .gauge .bar{position:absolute;left:0;right:0;top:10px;height:8px;display:flex;gap:3px}
#aq-app .gauge .bar i{flex:1;border-radius:4px;background:var(--c);opacity:.9}
#aq-app .gauge .mk{position:absolute;top:4px;width:20px;height:20px;margin-left:-10px;border-radius:50%;background:#fff;border:4px solid var(--bc);box-shadow:0 2px 8px rgba(0,0,0,.25);transition:left .7s cubic-bezier(.2,.9,.25,1),border-color .4s}
#aq-app .gauge .ed{position:absolute;top:22px;left:0;right:0;display:flex;justify-content:space-between;font-size:10.5px;font-weight:700;opacity:.5}
#aq-app .advice{font-size:14.5px;font-weight:600;line-height:1.4;margin:12px 0 12px;max-width:34em}
#aq-app .tips{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#aq-app .tip{display:flex;flex-direction:column;gap:3px;padding:9px 10px;border-radius:14px;background:color-mix(in srgb,var(--card) 62%,transparent);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);min-width:0}
#aq-app.dark .tip{background:rgba(255,255,255,.06)}
#aq-app .tip .tl svg{flex:0 0 auto}
#aq-app .tip .tl{display:flex;align-items:center;gap:5px;font-size:11px;font-weight:750;letter-spacing:.03em;text-transform:uppercase;opacity:.6}
#aq-app .tip .tv{font-size:13.5px;font-weight:800;line-height:1.2}
/* 24h */
#aq-app .fc{padding:15px 16px 12px}
#aq-app .fch{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
#aq-app h2{margin:0;font-size:17px;font-weight:800;letter-spacing:-.015em}
#aq-app .fch .rd{text-align:right;font-size:13px;font-weight:650;white-space:nowrap;min-height:34px}
#aq-app .fch .rd b{font-size:17px;font-weight:800;color:var(--tx)}
#aq-app .fch .rd .bd{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;vertical-align:1px}
#aq-app .plot{position:relative;height:132px;margin:8px 0 0;touch-action:pan-y;cursor:pointer}
#root.aq #aq-app .plot svg{display:block;width:100%;height:132px;overflow:visible}
#aq-app .plot .msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13.5px;font-weight:600}
#aq-app .hl{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
#aq-app .hl>div{padding:9px 11px;border-radius:14px;background:var(--soft);min-width:0}
#aq-app .hl .k{font-size:11px;font-weight:750;letter-spacing:.04em;text-transform:uppercase}
#aq-app .hl .v{font-size:14.5px;font-weight:800;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#aq-app .hl .v i{font-style:normal;font-weight:650;font-size:12.5px;opacity:.6;margin-left:4px}
/* pollutants */
#aq-app .sh{display:flex;align-items:baseline;justify-content:space-between;margin:20px 4px 8px}
#aq-app .sh small{font-size:12.5px;font-weight:600}
#aq-app .pg{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:6px}
#root.aq #aq-app .pt{display:flex;flex-direction:column;align-items:stretch;text-align:left;padding:13px 14px 13px;border-radius:20px;background:var(--card);box-shadow:var(--shadow);border:1px solid var(--line);min-height:116px;position:relative;font-size:14px}
#aq-app .pt .pn{display:flex;align-items:center;gap:6px;font-size:15px;font-weight:800}
#aq-app .pt .pn .tag{font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 6px;border-radius:6px;color:#fff;background:var(--c)}
#aq-app .pt .pf{font-size:12px;font-weight:600;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#aq-app .pt .pv{margin-top:auto;padding-top:8px;font-size:24px;font-weight:800;letter-spacing:-.03em;white-space:nowrap}
#aq-app .pt .pv small{font-size:12px;font-weight:650;letter-spacing:0;margin-left:3px;opacity:.55}
#aq-app .pt .pm{height:6px;border-radius:3px;background:var(--soft);margin-top:7px;overflow:hidden;position:relative}
#aq-app .pt .pm i{position:absolute;left:0;top:0;bottom:0;border-radius:3px;background:var(--c);transition:width .7s cubic-bezier(.2,.9,.25,1)}
#aq-app .pt .pm s{position:absolute;top:-2px;bottom:-2px;width:2px;background:var(--tx);opacity:.35;text-decoration:none}
#aq-app .pt .pw{font-size:11.5px;font-weight:650;margin-top:5px;white-space:nowrap}
#aq-app .pt.in{animation:aq-in .45s cubic-bezier(.2,.9,.25,1) both}
#aq-app .foot{font-size:11.5px;line-height:1.5;text-align:center;margin:16px 12px 4px}
/* states */
#aq-app .sk{display:block;border-radius:12px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--tx) 11%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:aq-sh 1.3s linear infinite}
#aq-app .err,#aq-app .empty{padding:30px 22px;text-align:center}
#aq-app .err .ring,#aq-app .empty .ring{width:68px;height:68px;margin:0 auto 12px;border-radius:50%;display:grid;place-items:center}
#aq-app .err .ring{color:#e5484d;background:rgba(229,72,77,.12)}
#aq-app .empty .ring{color:var(--accTx);background:color-mix(in srgb,var(--acc) 13%,transparent)}
#aq-app .err h3,#aq-app .empty h3{margin:0 0 6px;font-size:18px;font-weight:800;letter-spacing:-.01em}
#aq-app .err p,#aq-app .empty p{margin:0 auto 16px;font-size:14px;line-height:1.45;max-width:28em}
#aq-app .tries{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:14px}
#root.aq #aq-app .tries button{min-height:38px;padding:0 14px;border-radius:999px;font-size:14px;font-weight:700;background:var(--soft);white-space:nowrap}
#root.aq #aq-app .btn{min-height:46px;padding:0 20px;border-radius:15px;font-size:15px;font-weight:750;background:var(--acc);color:#fff;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:8px}
#root.aq #aq-app .btn.sec{background:color-mix(in srgb,var(--acc) 13%,transparent);color:var(--accTx)}
/* sheets */
#aq-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#aq-app .scrim{position:absolute;inset:0;background:rgba(4,20,28,.42);opacity:0;transition:opacity .28s}
#root.aq #aq-app .sheet{max-height:90%!important;max-width:none!important}
#aq-app .sheet{position:relative;width:100%;overflow:hidden;display:flex;flex-direction:column;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#aq-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 88%,#9fe3f2)}
#aq-app .layer.open .scrim{opacity:1}
#aq-app .layer.open .sheet{transform:translateY(0)}
#aq-app .sheet.drag{transition:none}
#aq-app .grab{display:flex;justify-content:center;padding:8px 0 2px;touch-action:none}
#aq-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#aq-app .shh{display:flex;align-items:center;justify-content:space-between;padding:0 8px 0 18px;touch-action:none}
#aq-app .shh h3{margin:0;font-size:18px;font-weight:800;letter-spacing:-.01em}
#aq-app .shb{overflow:auto;overscroll-behavior:contain;padding:4px 16px 8px;min-height:0;flex:1 1 auto}
#aq-app .srch{position:relative;margin:4px 0 6px}
#aq-app .srch svg{position:absolute;left:13px;top:50%;transform:translateY(-50%);opacity:.5}
#aq-app .srch input{width:100%;min-height:48px;border-radius:15px;border:1.5px solid transparent;background:var(--soft);color:var(--tx);padding:0 14px 0 40px;font:inherit;font-size:16px;outline:none;-webkit-appearance:none;appearance:none}
#aq-app .srch input::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none;display:none}
#aq-app .srch input:focus{border-color:color-mix(in srgb,var(--acc) 60%,transparent)}
#aq-app .grp{display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;margin:12px 4px 4px;min-height:28px}
#root.aq #aq-app .grp button{min-height:30px;padding:0 8px;border-radius:9px;font-size:12.5px;font-weight:750;letter-spacing:0;text-transform:none;color:var(--accTx)}
#aq-app .pr{display:flex;align-items:center;gap:4px;border-radius:15px}
#aq-app .pr.sel{background:color-mix(in srgb,var(--acc) 10%,transparent)}
#root.aq #aq-app .pr .pk{flex:1;min-width:0;display:flex;align-items:center;gap:12px;min-height:58px;padding:6px 8px 6px 10px;text-align:left;font-size:15px;border-radius:15px}
#aq-app .pr .pk:active{transform:none;background:var(--soft)}
#aq-app .pr .pl{flex:1;min-width:0}
#aq-app .pr .pc{font-weight:800;font-size:15.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#aq-app .pr .pn{font-size:12.5px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
#aq-app .pr .av{flex:0 0 auto;min-width:46px;height:30px;padding:0 9px;border-radius:10px;display:grid;place-items:center;font-size:14px;font-weight:800;color:#fff;background:var(--c,#9aa)}
#aq-app .pr .av.na{background:var(--soft);color:color-mix(in srgb,var(--tx) 45%,transparent)}
#aq-app .pr .gl{width:38px;height:38px;flex:0 0 38px;border-radius:12px;display:grid;place-items:center;background:var(--soft);color:var(--accTx)}
#root.aq #aq-app .pr .rm{width:44px;height:44px;min-height:44px;border-radius:12px;display:grid;place-items:center;color:color-mix(in srgb,var(--tx) 40%,transparent);flex:0 0 44px}
#aq-app .pr .rm:active{background:rgba(229,72,77,.12);color:#e5484d}
#aq-app .pr .exb{font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 6px;border-radius:6px;background:color-mix(in srgb,var(--acc) 14%,transparent);color:var(--accTx);margin-left:6px;vertical-align:2px}
#aq-app .none{text-align:center;padding:22px 0;font-size:14px}
/* pollutant sheet */
#aq-app .pdh{display:flex;align-items:flex-end;gap:12px;margin:6px 2px 4px}
#aq-app .pdh .v{font-size:46px;font-weight:800;letter-spacing:-.04em;line-height:1}
#aq-app .pdh .u{font-size:14px;font-weight:650;opacity:.55;padding-bottom:6px}
#aq-app .pdh .cat{margin-left:auto;margin-bottom:6px;font-size:12.5px;font-weight:800;padding:5px 10px;border-radius:999px;color:#fff;background:var(--c);white-space:nowrap}
#aq-app .pab{font-size:14.5px;line-height:1.5;margin:10px 2px 12px}
#aq-app .who{display:flex;gap:10px;align-items:center;padding:11px 13px;border-radius:15px;background:var(--soft);font-size:13.5px;font-weight:600;line-height:1.35}
#aq-app .who b{font-weight:800}
#aq-app .psp{margin:14px 0 4px}
#root.aq #aq-app .psp svg{display:block;width:100%;height:96px;overflow:visible}
#aq-app .psl{display:flex;justify-content:space-between;font-size:12px;font-weight:650;margin-top:4px}
/* toast */
#aq-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;min-height:52px;border-radius:16px;background:#0f2a33;color:#fff;font-size:14.5px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transform:translateY(20px);opacity:0;transition:transform .28s cubic-bezier(.2,.9,.25,1),opacity .2s;pointer-events:none}
#aq-app.dark .toast{background:#e6f7fb;color:#0b2a33}
#aq-app .toast.show{transform:none;opacity:1;pointer-events:auto}
#aq-app .toast span{flex:1;min-width:0}
#root.aq #aq-app .toast button{min-height:40px;padding:0 14px;border-radius:12px;font-size:14.5px;font-weight:800;color:#6fe0f5;white-space:nowrap}
#root.aq #aq-app.dark .toast button{color:#047e9a}
#aq-app .toast button:empty{display:none}
@keyframes aq-sh{0%{background-position:200% 0}100%{background-position:-200% 0}}
@keyframes aq-spin{to{transform:rotate(360deg)}}
@keyframes aq-in{from{opacity:0;transform:translateY(10px)}}
@media (prefers-reduced-motion:reduce){#aq-app *{animation:none!important;transition:none!important}}
`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'aq-app'
  root.appendChild(app)
  function applyTheme() {
    const t = ctx.theme || {}; const c = t.colors || {}
    const dark = !!t.dark
    app.className = dark ? 'dark' : 'light'
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()
  app.innerHTML = `
<div class="top">
  <button class="where" data-act="places" aria-label="Choose a place">
    <span class="pinc">${svg(I.pin, 19, 2.2)}</span>
    <span class="wt"><h1><span data-r="name">Air Quality</span><span class="cv">${svg(I.chev, 16, 2.6)}</span></h1>
    <span class="sub mut"><span class="dot wait" data-r="dot"></span><span data-r="src">Loading…</span></span></span>
  </button>
  <button class="ib" data-act="refresh" aria-label="Refresh">${svg(I.refresh, 20)}</button>
</div>
<div class="scroll" data-r="scroll"></div>
<div class="toast" role="status"><span></span><button></button></div>`
  const $ = (s, el = app) => el.querySelector(s)
  const scroller = $('[data-r=scroll]')

  // ── Air sample canvas (particles) ─────────────────────────────────────────
  let air = null // { cv, g, w, h, dpr, ps, col }
  function makeParticles(d) {
    const cur = d?.current || {}
    const pm25 = num(cur.pm2_5) ?? 0, pm10 = num(cur.pm10) ?? 0
    const fine = Math.round(clamp(16 + pm25 * 3.4, 16, 340))
    const coarse = Math.round(clamp((pm10 - pm25) * 1.1, 0, 90))
    const ps = []
    let s = 7
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 }
    for (let i = 0; i < fine + coarse; i++) {
      const big = i >= fine
      ps.push({ x: rnd(), y: rnd(), r: big ? 1.8 + rnd() * 1.6 : 0.7 + rnd() * 1.3, a: big ? 0.18 + rnd() * 0.2 : 0.3 + rnd() * 0.45,
        vx: (rnd() - 0.5) * 0.012, vy: -(0.006 + rnd() * 0.018) * (big ? 0.6 : 1), ph: rnd() * 6.28, kx: 0, ky: 0 })
    }
    return ps
  }
  function sizeAir() {
    if (!air) return
    const r = air.cv.getBoundingClientRect()
    if (!r.width) return
    air.dpr = Math.min(2, window.devicePixelRatio || 1)
    air.w = r.width; air.h = r.height
    air.cv.width = Math.round(r.width * air.dpr); air.cv.height = Math.round(r.height * air.dpr)
    drawAir()
  }
  function drawAir() {
    if (!air || !air.w) return
    const { g, w, h, dpr } = air
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, h)
    g.fillStyle = air.col
    // Specks fade towards the text column on the left so the number stays crisp.
    for (const p of air.ps) {
      const x = p.x * w, y = p.y * h
      const fade = 0.35 + 0.65 * clamp((x / w - 0.05) / 0.7, 0, 1)
      g.globalAlpha = p.a * fade
      g.beginPath(); g.arc(x, y, p.r, 0, 6.283); g.fill()
    }
    g.globalAlpha = 1
  }
  let lastStep = 0
  function stepAir(now) {
    if (!air) return
    const dt = lastStep ? Math.min(50, now - lastStep) / 16.7 : 1
    lastStep = now
    for (const p of air.ps) {
      p.ph += 0.02 * dt
      p.x += (p.vx + Math.sin(p.ph) * 0.0008 + p.kx) * dt * 0.06
      p.y += (p.vy + p.ky) * dt * 0.06
      p.kx *= 0.94; p.ky *= 0.94
      if (p.y < -0.02) { p.y = 1.02; p.x = Math.random() }
      if (p.y > 1.03) p.y = -0.01
      if (p.x < -0.02) p.x = 1.02
      if (p.x > 1.02) p.x = -0.02
    }
    drawAir()
  }
  function drift(ms) { if (reduced || !air) return; lastStep = 0; driftUntil = performance.now() + ms; kick() }
  function stir(cx, cy) {
    if (!air || reduced) return
    const r = air.cv.getBoundingClientRect()
    const fx = (cx - r.left) / r.width, fy = (cy - r.top) / r.height
    for (const p of air.ps) {
      const dx = p.x - fx, dy = p.y - fy, d = Math.hypot(dx, dy) + 0.04
      const f = 0.09 / (d * d * 30 + 1)
      p.kx += (dx / d) * f; p.ky += (dy / d) * f
    }
    drift(5000)
  }

  // ── Toast ─────────────────────────────────────────────────────────────────
  const toastEl = $('.toast')
  let toastT = 0, toastAct = null
  function toast(msg, actLabel, act) {
    toastEl.querySelector('span').textContent = msg
    toastEl.querySelector('button').textContent = actLabel || ''
    toastAct = act || null
    toastEl.classList.add('show')
    if (toastT) { clearTimeout(toastT); timers.delete(toastT) }
    toastT = later(() => { toastEl.classList.remove('show'); toastAct = null }, 4200)
  }
  toastEl.querySelector('button').addEventListener('click', () => { const a = toastAct; toastAct = null; toastEl.classList.remove('show'); if (a) a() })

  // ── Network ───────────────────────────────────────────────────────────────
  async function http(url, cacheSeconds = 600) {
    const res = await ctx.data.http({ url, cacheSeconds })
    if (!res || res.status < 200 || res.status >= 300) {
      const reason = res?.data?.reason || (res?.status ? `HTTP ${res.status}` : 'No response')
      throw new Error(`Open-Meteo didn't answer (${reason}).`)
    }
    if (!res.data) throw new Error('Open-Meteo sent an unreadable answer.')
    if (res.data.error) throw new Error(res.data.reason || 'Open-Meteo rejected the request.')
    return res.data
  }
  const detailUrl = (p) => `${AQ}?latitude=${p.lat}&longitude=${p.lon}&current=${CUR_VARS.join(',')}&hourly=${HR_VARS.join(',')}&forecast_hours=25&timezone=auto`
  const summaryUrl = (ps) => `${AQ}?latitude=${ps.map((p) => p.lat).join(',')}&longitude=${ps.map((p) => p.lon).join(',')}&current=us_aqi,european_aqi&timezone=auto`

  async function loadDetail(force) {
    const p = selPlace()
    if (!p) return
    const seq = ++loadSeq
    const hadSame = detail && detail.pid === p.id
    if (!hadSame) { detail = null; selHour = -1 }
    detailState = hadSame ? detailState : 'loading'
    setSpin(true); paintHeader(); if (!hadSame) paintBody()
    try {
      const d = await http(detailUrl(p), force ? 60 : 600)
      if (!alive || seq !== loadSeq) return
      if (!d.current || !d.hourly || !Array.isArray(d.hourly.time)) throw new Error('No air-quality data for this spot.')
      detail = { pid: p.id, d, at: Date.now() }; detailState = 'ok'; stale = false; detailErr = ''
      lastLoad = Date.now()
      savePrefs()
    } catch (e) {
      if (!alive || seq !== loadSeq) return
      detailErr = e?.message || 'Something went wrong.'
      if (detail && detail.pid === p.id) { stale = true; detailState = 'ok' } else detailState = 'error'
    }
    setSpin(false)
    paintHeader(); paintBody(true)
  }
  async function loadSummaries() {
    if (!places.length) return
    try {
      const d = await http(summaryUrl(places), 900)
      if (!alive) return
      const arr = Array.isArray(d) ? d : [d]
      arr.forEach((row, i) => { const p = places[i]; if (p && row?.current) summaries[p.id] = { us: num(row.current.us_aqi), eu: num(row.current.european_aqi) } })
    } catch { /* chips simply show no value */ }
    if (alive) { paintChips(); paintPlacesList() }
  }
  function refreshAll(force) { loadDetail(force); loadSummaries() }

  // ── Store ─────────────────────────────────────────────────────────────────
  async function loadStore() {
    let rows = []
    try { rows = await ctx.store.list() } catch (e) { storeErr = e?.message || 'Storage unavailable.'; rows = [] }
    let meta = rows.find((r) => r.key === 'meta')?.value
    places = rows.filter((r) => r.key.startsWith('place:') && r.value && Number.isFinite(r.value.lat) && Number.isFinite(r.value.lon)).map((r) => r.value)
    if (!meta && !places.length && !storeErr) {
      const t = Date.now()
      places = EXAMPLES.slice(0, 4).map((p, i) => ({ ...p, at: t + i, example: true }))
      try { await Promise.all([...places.map((p) => ctx.store.put('place:' + p.id, p)), ctx.store.put('meta', { seeded: true })]) } catch {}
    } else if (!places.length && storeErr) {
      // Still show something real when storage is down: the examples, unsaved.
      places = EXAMPLES.slice(0, 4).map((p, i) => ({ ...p, at: i, example: true }))
    }
    places.sort((a, b) => (a.at || 0) - (b.at || 0))
    if (!places.find((p) => p.id === selId)) selId = places[0]?.id || null
  }
  async function addPlace(r) {
    const id = String(r.id)
    let p = places.find((x) => x.id === id)
    if (!p) {
      if (places.length >= MAX_PLACES) { toast(`You can keep up to ${MAX_PLACES} places.`); return }
      p = { id, name: r.name, admin: r.admin1 || r.admin || '', country: r.country || '', cc: r.country_code || r.cc || '', lat: r.latitude ?? r.lat, lon: r.longitude ?? r.lon, at: Date.now(), example: false }
      places.push(p)
      ctx.store.put('place:' + id, p).catch(() => toast("Couldn't save this place. It will be gone after a reload."))
      ctx.store.put('meta', { seeded: true }).catch(() => {})
    }
    selectPlace(id)
    loadSummaries()
  }
  function removePlace(id) {
    const i = places.findIndex((p) => p.id === id)
    if (i < 0) return
    const [p] = places.splice(i, 1)
    ctx.store.delete('place:' + id).catch(() => {})
    if (selId === id) { selId = places[0]?.id || null; detail = null; selHour = -1; if (selId) loadDetail(); savePrefs() }
    paintAll()
    toast(`${p.name} removed`, 'Undo', () => {
      if (places.find((x) => x.id === p.id)) return
      places.splice(Math.min(i, places.length), 0, p)
      ctx.store.put('place:' + p.id, p).catch(() => {})
      if (!selId) selectPlace(p.id); else paintAll()
    })
  }
  function removeExamples() {
    const ex = places.filter((p) => p.example)
    if (!ex.length) return
    places = places.filter((p) => !p.example)
    ex.forEach((p) => ctx.store.delete('place:' + p.id).catch(() => {}))
    if (!places.find((p) => p.id === selId)) { selId = places[0]?.id || null; detail = null; selHour = -1; if (selId) loadDetail() }
    savePrefs(); paintAll()
    toast('Example cities removed', 'Undo', () => {
      ex.forEach((p) => { if (!places.find((x) => x.id === p.id)) { places.push(p); ctx.store.put('place:' + p.id, p).catch(() => {}) } })
      places.sort((a, b) => (a.at || 0) - (b.at || 0))
      if (!selId) selectPlace(places[0].id); else { paintAll(); loadSummaries() }
    })
  }
  function selectPlace(id) {
    if (selId === id && detail?.pid === id && detailState === 'ok') { paintAll(); return }
    selId = id; selHour = -1; savePrefs()
    paintAll(); loadDetail()
    scroller.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
  }

  // ── Painting ──────────────────────────────────────────────────────────────
  const refreshBtn = $('[data-act=refresh]')
  const setSpin = (on) => refreshBtn.classList.toggle('spin', !!on)
  function paintHeader() {
    const p = selPlace()
    $('[data-r=name]').textContent = p ? p.name : 'Air Quality'
    const dot = $('[data-r=dot]'), src = $('[data-r=src]')
    dot.className = 'dot'
    if (!p) { dot.classList.add('wait'); src.textContent = 'Add a city to begin'; return }
    const where = [p.admin && p.admin !== p.name ? p.admin : '', p.country].filter(Boolean).join(', ')
    if (detailState === 'loading' && !detail) { dot.classList.add('wait'); src.textContent = where || 'Loading…'; return }
    if (stale || detailState === 'error') { dot.classList.add('off'); src.textContent = 'Offline · ' + (where || 'last reading'); return }
    src.textContent = where || 'Live'
  }
  function aqiOf(d, sc) { return num(d?.current?.[SCALES[sc].key]) }
  function chipHtml(p) {
    const s = summaries[p.id]
    const v = s ? s[scale] : null
    const on = p.id === selId
    const live = on && detail?.pid === p.id ? aqiOf(detail.d, scale) : v
    const c = live != null ? bandOf(scale, live).c : 'color-mix(in srgb,currentColor 25%,transparent)'
    return `<button class="chip${on ? ' on' : ''}" data-pick="${esc(p.id)}" style="--c:${c}"><span class="cd"></span>${esc(p.name)}<span class="cv">${live != null ? nf0.format(live) : '—'}</span></button>`
  }
  function paintChips() {
    const el = $('[data-r=chips]')
    if (!el) return
    const keep = el.scrollLeft
    el.innerHTML = places.map(chipHtml).join('') + `<button class="chip add" data-act="places" aria-label="Add a city">${svg(I.plus, 16, 2.6)}Add</button>`
    el.scrollLeft = keep
    // Keep the selected chip in view (a newly added city lands at the end).
    const on = el.querySelector('.chip.on')
    if (on && el.clientWidth) {
      const l = on.offsetLeft - el.offsetLeft, r = l + on.offsetWidth
      if (l < el.scrollLeft + 16 || r > el.scrollLeft + el.clientWidth - 16) el.scrollLeft = Math.max(0, l - 16)
    }
  }

  function skeleton() {
    return `<div class="chips" data-r="chips"></div>
<div class="hero" style="--bc:#9fb7bf"><div class="hrow"><span class="sk" style="width:90px;height:14px"></span><span class="sk" style="width:96px;height:32px"></span></div>
<div class="big"><span class="sk" style="width:120px;height:84px;border-radius:18px"></span><div class="lab"><span class="sk" style="width:110px;height:26px;border-radius:999px"></span><span class="sk" style="width:130px;height:14px;margin-top:9px"></span></div></div>
<span class="sk" style="height:8px;margin:20px 0 22px"></span><span class="sk" style="height:14px;width:88%"></span><span class="sk" style="height:14px;width:62%;margin-top:8px"></span>
<div class="tips" style="margin-top:14px"><span class="sk" style="height:52px"></span><span class="sk" style="height:52px"></span><span class="sk" style="height:52px"></span></div></div>
<div class="card fc"><span class="sk" style="width:130px;height:18px"></span><span class="sk" style="height:120px;margin-top:16px"></span></div>`
  }

  function paintBody(fresh) {
    if (air) air = null
    const p = selPlace()
    if (!p) { scroller.innerHTML = emptyHtml(); return }
    if (!detail || detail.pid !== p.id) {
      if (detailState === 'error') {
        scroller.innerHTML = `<div class="chips" data-r="chips"></div><div class="card err"><div class="ring">${svg(I.cloud, 30)}</div><h3>Couldn't load the air for ${esc(p.name)}</h3><p class="mut">${esc(detailErr)}</p><button class="btn" data-act="retry">${svg(I.refresh, 18, 2.4)}Retry</button></div>`
      } else scroller.innerHTML = skeleton()
      paintChips(); return
    }
    const d = detail.d, cur = d.current || {}
    const v = aqiOf(d, scale)
    const bi = v != null ? bandIdx(scale, v) : 0
    const band = SCALES[scale].bands[bi]
    // Main pollutant = highest sub-index on the chosen scale.
    let main = null, mainV = -1
    for (const pol of POLS) { const k = pol[scale]; const sv = k ? num(cur[k]) : null; if (sv != null && sv > mainV) { mainV = sv; main = pol } }
    const exN = places.filter((x) => x.example).length
    const mine = places.length - exN
    const ageMin = Math.round((Date.now() - (detail.at || 0)) / 60000)
    const ex = exN ? `<div class="ex"><span><b>Examples</b> · live data</span>${mine ? '' : '<button data-act="places">Add city</button>'}<button data-act="rmex">Remove</button></div>` : ''
    const warn = stale ? `<div class="warn">${svg(I.cloud, 18)}<span>Couldn't refresh. Showing the reading from ${ageMin < 90 ? ageMin + ' min' : Math.round(ageMin / 60) + ' h'} ago.</span><button data-act="retry">Retry</button></div>` : ''
    const tips = TIPS[bi].map(([ic, k, val]) => `<div class="tip"><span class="tl">${svg(I[ic], 13, 2.4)}${k}</span><span class="tv">${val}</span></div>`).join('')
    const sc = SCALES[scale]
    const edges = scale === 'us' ? ['0', '50', '100', '150', '200', '300', '500'] : ['0', '20', '40', '60', '80', '100', '']
    scroller.innerHTML = `<div class="chips" data-r="chips"></div>${warn}
<div class="hero" data-r="hero" style="--bc:${band.c}">
  <canvas class="air" aria-hidden="true"></canvas>
  <div class="hrow"><span class="now">${esc(sc.tag)} · ${esc(hourLbl(cur.time))} local</span>
    <div class="seg" role="tablist"><button data-scale="us" class="${scale === 'us' ? 'on' : ''}">US</button><button data-scale="eu" class="${scale === 'eu' ? 'on' : ''}">EU</button></div></div>
  <div class="big"><span class="v" data-r="aqi">${v != null ? nf0.format(v) : '—'}</span>
    <div class="lab"><span class="cat">${esc(band.short || band.label)}</span><div class="main">${main ? 'Main pollutant · ' + esc(main.n) : 'No pollutant data'}</div></div></div>
  <div class="gauge"><div class="bar">${sc.bands.map((b) => `<i style="--c:${b.c}"></i>`).join('')}</div>
    <span class="mk" data-r="mk" style="left:${(v != null ? gaugePos(scale, v) : 0) * 100}%"></span>
    <div class="ed">${edges.map((e) => `<span>${e}</span>`).join('')}</div></div>
  <p class="advice">${esc(band.label !== (band.short || band.label) ? band.label + '. ' : '')}${esc(band.tip)}</p>
  <div class="tips">${tips}</div>
</div>${ex}
<div class="card fc"><div class="fch"><div><h2>Next 24 hours</h2><div class="mut" style="font-size:12.5px;font-weight:600;margin-top:2px">Drag across the bars</div></div><div class="rd mut" data-r="rd"></div></div>
  <div class="plot" data-r="plot"></div><div class="hl" data-r="hl"></div></div>
<div class="sh"><h2>Pollutants</h2><small class="mut">vs WHO guideline</small></div>
<div class="pg">${POLS.map((pol, i) => polTile(pol, cur, main, i, fresh)).join('')}</div>
<p class="foot mut">${cur.uv_index != null ? `UV index ${nf1.format(cur.uv_index)} · ` : ''}${num(cur.dust) ? `Dust ${nf0.format(cur.dust)} µg/m³ · ` : ''}Model forecast for this area, not a ground station.<br>Data: Open-Meteo · Copernicus CAMS · updated <span style="white-space:nowrap">${esc(CLOCK_FMT.format(new Date(detail.at || Date.now())))}</span></p>`
    paintChips()
    // AQI tween + gauge marker slide from the previous value.
    const aqiEl = $('[data-r=aqi]')
    if (v != null && fresh && shownAqi != null && shownAqi !== v) {
      const mk = $('[data-r=mk]')
      if (mk) { mk.style.transition = 'none'; mk.style.left = gaugePos(scale, shownAqi) * 100 + '%'; mk.getBoundingClientRect(); mk.style.transition = ''; mk.style.left = gaugePos(scale, v) * 100 + '%' }
      tween('aqi', shownAqi, v, (x) => { if (aqiEl.isConnected) aqiEl.textContent = nf0.format(Math.round(x)) })
    }
    shownAqi = v
    const cv = $('canvas.air')
    air = { cv, g: cv.getContext('2d'), w: 0, h: 0, dpr: 1, ps: makeParticles(d), col: band.c }
    sizeAir()
    if (fresh) drift(6500)
    paintChart()
  }
  function polTile(pol, cur, main, i, fresh) {
    const val = num(cur[pol.k])
    const sv = pol[scale] ? num(cur[pol[scale]]) : null
    const c = sv != null ? bandOf(scale, sv).c : (num(cur[pol.us]) != null ? bandOf('us', num(cur[pol.us])).c : '#8aa')
    const ratio = val != null ? val / pol.who : 0
    const rc = ratio <= 1 ? '#2db86e' : ratio <= 2 ? '#e8b520' : ratio <= 4 ? '#f0802c' : ratio <= 8 ? '#e5484d' : '#8e4ec6'
    const w = clamp(ratio / 2, 0, 1) * 100
    const big = pol.k === 'carbon_monoxide' && val != null ? nf0.format(val) : val != null ? (val >= 100 ? nf0.format(val) : nf1.format(val)) : '—'
    return `<button class="pt${fresh ? ' in' : ''}" data-pol="${pol.k}" style="--c:${c};animation-delay:${i * 40}ms">
  <span class="pn">${esc(pol.n)}${main === pol ? '<span class="tag">Main</span>' : ''}</span><span class="pf mut">${esc(pol.full)}</span>
  <span class="pv">${big}<small>µg/m³</small></span>
  <span class="pm"><i style="width:${w}%;background:${rc}"></i><s style="left:50%"></s></span>
  <span class="pw mut">${val != null ? (ratio < 0.1 ? 'Well under' : nf1.format(ratio) + '× ') + (ratio < 0.1 ? ' guideline' : 'guideline') : 'No reading'}</span></button>`
  }

  // 24-hour bar chart (SVG, sized to its box).
  function series() {
    const h = detail?.d?.hourly
    if (!h) return []
    const key = SCALES[scale].key
    const out = []
    for (let i = 0; i < h.time.length && out.length < 25; i++) out.push({ t: h.time[i], v: num(h[key]?.[i]) })
    return out
  }
  function paintChart() {
    const plot = $('[data-r=plot]'), hl = $('[data-r=hl]')
    if (!plot) return
    const s = series()
    const vals = s.map((x) => x.v).filter((x) => x != null)
    if (!vals.length) { plot.innerHTML = '<div class="msg mut">No forecast for this spot.</div>'; hl.innerHTML = ''; paintReadout(); return }
    const W = plot.clientWidth || 320, H = 132, top = 8, bot = 22, gut = 26
    const n = s.length, gap = n > 20 ? 2 : 4
    const bw = (W - gut - gap * (n - 1)) / n
    const floor = scale === 'us' ? 75 : 50
    const maxV = Math.max(floor, Math.max(...vals) * 1.12)
    const y = (v) => top + (H - top - bot) * (1 - v / maxV)
    const lines = SCALES[scale].edges.slice(1, -1).filter((e) => e < maxV).map((e) =>
      `<line x1="0" x2="${W - gut + 4}" y1="${y(e).toFixed(1)}" y2="${y(e).toFixed(1)}" stroke="currentColor" stroke-opacity=".14" stroke-dasharray="3 4"/><text x="${W}" y="${(y(e) + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="700" fill="currentColor" fill-opacity=".38">${e}</text>`).join('')
    let bars = ''
    s.forEach((pt, i) => {
      if (pt.v == null) return
      const x = i * (bw + gap), yy = y(pt.v), hh = Math.max(3, H - bot - yy)
      const op = selHour < 0 ? (i === 0 ? 1 : 0.82) : i === selHour ? 1 : 0.35
      bars += `<rect x="${x.toFixed(1)}" y="${(H - bot - hh).toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" rx="${Math.min(4, bw / 2).toFixed(1)}" fill="${bandOf(scale, pt.v).c}" fill-opacity="${op}"/>`
    })
    const lbl = [0, 6, 12, 18, 24].filter((i) => i < n).map((i) => {
      const x = i * (bw + gap) + bw / 2
      const t = i === 0 ? 'Now' : hourLbl(s[i].t)
      const anchor = i === 0 ? 'start' : i >= n - 1 ? 'end' : 'middle'
      return `<text x="${(i === 0 ? 0 : i >= n - 1 ? W - gut : x).toFixed(1)}" y="${H - 5}" text-anchor="${anchor}" font-size="11" font-weight="700" fill="currentColor" fill-opacity="${i === 0 ? '.8' : '.5'}">${esc(t)}</text>`
    }).join('')
    const sel = selHour >= 0 ? `<rect x="${(selHour * (bw + gap) - 1).toFixed(1)}" y="0" width="${(bw + 2).toFixed(1)}" height="${H - bot + 2}" rx="5" fill="currentColor" fill-opacity=".06"/>` : ''
    plot.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-label="AQI forecast for the next 24 hours">${lines}${sel}${bars}${lbl}</svg>`
    plot._geo = { bw, gap, n }
    // Cleanest 3-hour window ahead and the peak.
    let best = -1, bestAvg = Infinity
    for (let i = 1; i + 2 < n; i++) {
      const w = [s[i].v, s[i + 1].v, s[i + 2].v]
      if (w.some((x) => x == null)) continue
      const a = (w[0] + w[1] + w[2]) / 3
      if (a < bestAvg - 0.01) { bestAvg = a; best = i }
    }
    let peak = 0
    s.forEach((pt, i) => { if (pt.v != null && (s[peak].v == null || pt.v > s[peak].v)) peak = i })
    const plus3 = (t) => { const d0 = wall(t); return d0 ? hourLbl(new Date(d0.getTime() + 3 * 3600e3).toISOString().slice(0, 16)) : "" }
    const dayTag = (t) => { const a = wall(s[0].t), b = wall(t); return a && b && a.getUTCDate() !== b.getUTCDate() ? ' ' + WDAY_FMT.format(b) : '' }
    hl.innerHTML = `<div><div class="k mut">Cleanest air</div><div class="v">${best > 0 ? esc(hourLbl(s[best].t) + '–' + plus3(s[best].t)) + `<i>~${nf0.format(bestAvg)}</i>` : '—'}</div></div>
<div><div class="k mut">Peak</div><div class="v">${esc(peak === 0 ? 'Now' : hourLbl(s[peak].t) + dayTag(s[peak].t))}<i>${nf0.format(s[peak].v)}</i></div></div>`
    paintReadout()
  }
  function paintReadout() {
    const rd = $('[data-r=rd]')
    if (!rd) return
    const s = series()
    const i = selHour >= 0 ? selHour : 0
    const pt = s[i]
    if (!pt || pt.v == null) { rd.innerHTML = ''; return }
    const b = bandOf(scale, pt.v)
    const dayDiff = (() => { const a = wall(s[0].t), c = wall(pt.t); return a && c && a.getUTCDate() !== c.getUTCDate() ? ' ' + WDAY_FMT.format(c) : '' })()
    rd.innerHTML = `${esc(i === 0 ? 'Now' : hourLbl(pt.t) + dayDiff)}<br><span class="bd" style="background:${b.c}"></span><b>${nf0.format(pt.v)}</b> ${esc(b.short || b.label)}`
  }

  function emptyHtml() {
    return `<div class="card empty" style="margin-top:8px"><div class="ring">${svg(I.wind, 32)}</div><h3>What are you breathing?</h3>
<p class="mut">Add a city to see its air quality index, the main pollutants and how the next 24 hours look.</p>
<button class="btn" data-act="places">${svg(I.search, 18, 2.4)}Search a city</button>
<div class="tries">${EXAMPLES.map((e) => `<button data-try="${e.id}">${esc(e.name)}</button>`).join('')}</div></div>`
  }
  function paintAll() { paintHeader(); paintBody(false); paintPlacesList() }

  // ── Sheets ────────────────────────────────────────────────────────────────
  let layer = null
  function openSheet(title, bodyHtml, onMount) {
    closeSheet(true)
    layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim" data-close></div><div class="sheet" role="dialog" aria-label="${esc(title)}"><div class="grab"><span></span></div>
<div class="shh"><h3>${esc(title)}</h3><button class="ib" data-close aria-label="Close">${svg(I.x, 20)}</button></div><div class="shb">${bodyHtml}</div></div>`
    app.appendChild(layer)
    const sheet = layer.querySelector('.sheet')
    layer.getBoundingClientRect()
    layer.classList.add('open')
    // Swipe down on the handle / title bar to dismiss.
    let sy = null, dy = 0
    const down = (e) => { sy = e.clientY; dy = 0; sheet.classList.add('drag'); e.currentTarget.setPointerCapture?.(e.pointerId) }
    const move = (e) => { if (sy == null) return; dy = Math.max(0, e.clientY - sy); sheet.style.transform = `translateY(${dy}px)` }
    const up = () => { if (sy == null) return; sy = null; sheet.classList.remove('drag'); sheet.style.transform = ''; if (dy > 90) closeSheet() }
    for (const h of layer.querySelectorAll('.grab,.shh')) { h.addEventListener('pointerdown', down); h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up) }
    onMount?.(layer)
  }
  function closeSheet(now) {
    if (!layer) return
    const l = layer; layer = null; sheetKind = ''
    if (now || reduced) { l.remove(); return }
    l.classList.remove('open')
    later(() => l.remove(), 340)
  }
  let sheetKind = ''
  let geoSeq = 0, geoT = 0, geoQ = '', geoRes = null, geoErr = ''
  function placeRow(p) {
    const s = summaries[p.id]; const v = s ? s[scale] : null
    const live = p.id === selId && detail?.pid === p.id ? aqiOf(detail.d, scale) : v
    const c = live != null ? bandOf(scale, live).c : ''
    return `<div class="pr${p.id === selId ? ' sel' : ''}"><button class="pk" data-pick="${esc(p.id)}"><span class="pl"><div class="pc">${esc(p.name)}${p.example ? '<span class="exb">Example</span>' : ''}</div><div class="pn mut">${esc([p.admin && p.admin !== p.name ? p.admin : '', p.country].filter(Boolean).join(', '))}</div></span>
<span class="av${live == null ? ' na' : ''}" style="${c ? '--c:' + c : ''}">${live != null ? nf0.format(live) : '—'}</span></button><button class="rm" data-rm="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${svg(I.x, 18, 2.4)}</button></div>`
  }
  function placesBody() {
    if (geoQ.trim().length >= 2) {
      if (geoErr) return `<div class="none mut">${esc(geoErr)}<br><button class="btn sec" style="margin-top:12px" data-act="georetry">Retry</button></div>`
      if (!geoRes) return `<div style="padding:6px 0">${'<span class="sk" style="height:52px;margin:6px 0"></span>'.repeat(3)}</div>`
      if (!geoRes.length) return `<div class="none mut">No place called “${esc(geoQ.trim())}”. Try another spelling.</div>`
      return `<div class="grp mut">Results</div>` + geoRes.map((r, i) => `<div class="pr"><button class="pk" data-geo="${i}"><span class="gl">${svg(I.pin, 18, 2.2)}</span><span class="pl"><div class="pc">${esc(r.name)}</div><div class="pn mut">${esc([r.admin1, r.country].filter(Boolean).join(', '))}</div></span></button></div>`).join('')
    }
    const exN = places.filter((p) => p.example).length
    return `<div class="grp mut"><span>Your places · ${places.length}</span>${exN ? '<button data-act="rmex">Remove examples</button>' : ''}</div>` +
      (places.length ? places.map(placeRow).join('') : '<div class="none mut">No places yet. Search for your city above.</div>')
  }
  function paintPlacesList() {
    if (sheetKind !== 'places' || !layer) return
    const box = layer.querySelector('[data-r=plist]')
    if (box) box.innerHTML = placesBody()
  }
  function openPlaces(focus) {
    geoQ = ''; geoRes = null; geoErr = ''
    openSheet('Places', `<div class="srch">${svg(I.search, 18, 2.2)}<input type="search" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder="Search a city or town" aria-label="Search a city"></div><div data-r="plist">${placesBody()}</div>`, (l) => {
      const inp = l.querySelector('input')
      inp.addEventListener('input', () => {
        geoQ = inp.value; geoRes = null; geoErr = ''
        if (geoT) { clearTimeout(geoT); timers.delete(geoT) }
        paintPlacesList()
        if (geoQ.trim().length >= 2) geoT = later(() => searchGeo(), 320)
      })
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur() } })
      if (focus) later(() => { try { inp.focus({ preventScroll: true }) } catch {} }, 360)
    })
    sheetKind = 'places'
  }
  async function searchGeo() {
    const q = geoQ.trim(); const seq = ++geoSeq
    try {
      const d = await http(`${GEO}?name=${encodeURIComponent(q)}&count=8&language=en&format=json`, 86400)
      if (!alive || seq !== geoSeq) return
      geoRes = (d.results || []).filter((r) => Number.isFinite(r.latitude) && Number.isFinite(r.longitude))
    } catch (e) {
      if (!alive || seq !== geoSeq) return
      geoErr = (e?.message || 'Search failed.').replace("Open-Meteo didn't answer", "The city search didn't answer")
    }
    paintPlacesList()
  }
  function openPollutant(k) {
    const pol = POLS.find((p) => p.k === k)
    if (!pol || !detail) return
    const d = detail.d, cur = d.current || {}
    const val = num(cur[pol.k])
    const sv = pol[scale] ? num(cur[pol[scale]]) : num(cur[pol.us])
    const scU = pol[scale] ? scale : 'us'
    const b = sv != null ? bandOf(scU, sv) : null
    const hs = (d.hourly?.[pol.k] || []).slice(0, 25).map(num)
    const okv = hs.filter((x) => x != null)
    let spark = ''
    if (okv.length > 1) {
      const W = 320, H = 96, mx = Math.max(pol.who * 1.15, ...okv) , mn = 0
      const x = (i) => (i / (hs.length - 1)) * W, y = (v) => 6 + (H - 12) * (1 - (v - mn) / (mx - mn))
      let dpath = '', first = true
      hs.forEach((v, i) => { if (v == null) { first = true; return } dpath += `${first ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; first = false })
      const col = b ? b.c : 'var(--acc)'
      const wy = y(pol.who).toFixed(1)
      spark = `<div class="psp"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="aqg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".32"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
<line x1="0" x2="${W}" y1="${wy}" y2="${wy}" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>
<path d="${dpath}L${W},${H}L0,${H}Z" fill="url(#aqg)"/><path d="${dpath}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
<div class="psl mut"><span>Now</span><span>Dashed line: WHO guideline</span><span>+24 h</span></div></div>`
    }
    const lo = okv.length ? Math.min(...okv) : null, hi = okv.length ? Math.max(...okv) : null
    const fmt = (v) => (v == null ? '—' : v >= 100 ? nf0.format(v) : nf1.format(v))
    openSheet(`${pol.n} · ${pol.full}`, `<div class="pdh"><span class="v">${fmt(val)}</span><span class="u">µg/m³</span>${b ? `<span class="cat" style="--c:${b.c}">${esc(b.short || b.label)}</span>` : ''}</div>
<div class="who"><span>WHO guideline <b>${nf0.format(pol.who)} µg/m³</b> (${pol.whoTxt}).${val != null ? ` Right now: <b>${nf1.format(val / pol.who)}×</b>.` : ''}</span></div>
${spark}${lo != null ? `<div class="psl" style="margin-top:10px;font-size:13px"><span class="mut">Next 24 h: low <b style="color:var(--tx)">${fmt(lo)}</b></span><span class="mut">high <b style="color:var(--tx)">${fmt(hi)}</b></span></div>` : ''}
<p class="pab">${esc(pol.about)}</p>`)
    sheetKind = 'pol'
  }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    const t = e.target.closest('button,[data-close]')
    if (!t || !app.contains(t)) return
    if (t.hasAttribute('data-close')) { closeSheet(); return }
    const act = t.dataset.act
    if (act === 'places') { openPlaces(places.length === 0 || places.every((p) => p.example)); return }
    if (act === 'refresh') { if (selPlace()) refreshAll(true); return }
    if (act === 'retry') { refreshAll(true); return }
    if (act === 'rmex') { removeExamples(); paintPlacesList(); return }
    if (act === 'georetry') { geoErr = ''; geoRes = null; paintPlacesList(); searchGeo(); return }
    if (t.dataset.scale) {
      if (t.dataset.scale === scale) return
      scale = t.dataset.scale; savePrefs(); shownAqi = null; flushTweens(); paintBody(false); return
    }
    if (t.dataset.pick) { const id = t.dataset.pick; if (layer) closeSheet(); selectPlace(id); return }
    if (t.dataset.rm) { removePlace(t.dataset.rm); paintPlacesList(); return }
    if (t.dataset.geo != null && geoRes) { const r = geoRes[+t.dataset.geo]; if (r) { closeSheet(); addPlace(r) } return }
    if (t.dataset.try) { const ex = EXAMPLES.find((x) => x.id === t.dataset.try); if (ex) addPlace(ex); return }
    if (t.dataset.pol) { openPollutant(t.dataset.pol) }
  })
  // Tap the hero to stir the air sample.
  app.addEventListener('pointerdown', (e) => {
    const hero = e.target.closest('[data-r=hero]')
    if (hero && !e.target.closest('button')) stir(e.clientX, e.clientY)
  })
  // Scrub the 24-hour chart.
  let scrubbing = false
  const pickHour = (e) => {
    const plot = $('[data-r=plot]'); if (!plot || !plot._geo) return
    const r = plot.getBoundingClientRect(); const { bw, gap, n } = plot._geo
    const i = clamp(Math.floor((e.clientX - r.left) / (bw + gap)), 0, n - 1)
    if (i !== selHour) { selHour = i; paintChart() }
  }
  app.addEventListener('pointerdown', (e) => { if (e.target.closest('[data-r=plot]')) { scrubbing = true; pickHour(e) } })
  app.addEventListener('pointermove', (e) => { if (scrubbing) pickHour(e) })
  const endScrub = () => { scrubbing = false }
  app.addEventListener('pointerup', endScrub); app.addEventListener('pointercancel', endScrub)

  // Resize: re-measure the canvas and redraw the chart.
  let ro = null
  try {
    let rT = 0
    ro = new ResizeObserver(() => { if (rT) return; rT = later(() => { rT = 0; sizeAir(); paintChart() }, 120) })
    ro.observe(app)
  } catch {}

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const startPoll = () => { if (!poll) poll = setInterval(() => { if (!ctx.paused && Date.now() - lastLoad > 25 * 60000) refreshAll(false) }, 5 * 60000) }
  const stopPoll = () => { if (poll) clearInterval(poll); poll = 0 }
  const offTheme = ctx.onThemeChange?.(() => { applyTheme(); if (air) { drawAir() } })
  const offPause = ctx.onPause?.(() => { stopPoll(); flushTweens(); driftUntil = 0; if (raf) cancelAnimationFrame(raf); raf = 0 })
  const offResume = ctx.onResume?.(() => { startPoll(); if (Date.now() - lastLoad > 10 * 60000) refreshAll(false); else drift(2500) })
  ctx.onCleanup(() => {
    alive = false
    stopPoll(); clearTimers(); tweens.clear()
    if (raf) cancelAnimationFrame(raf); raf = 0
    try { ro?.disconnect() } catch {}
    try { offTheme?.(); offPause?.(); offResume?.() } catch {}
    root.innerHTML = ''
  })

  // ── Boot ──────────────────────────────────────────────────────────────────
  scroller.innerHTML = skeleton()
  await loadStore()
  if (!alive) return
  if (storeErr) toast("Your places couldn't be loaded. Showing example cities.")
  if (detail && detail.pid !== selId) detail = null
  if (detail) { detailState = 'ok'; stale = false }
  paintAll()
  if (selId) {
    await Promise.all([loadDetail(false), loadSummaries()])
  }
  startPoll()
}
