// nexow:mobile-ready
// Aurora Watch — live aurora odds for your spots from NOAA's Space Weather Prediction Center
// (keyless JSON, read through ctx.data.http): the OVATION aurora model (30-90 min nowcast on a
// 1° grid), the planetary Kp index (1-minute estimate + observed / predicted 3-hour values),
// the NOAA G-scale daily outlook and the real-time solar wind. Cloud cover for "tonight" comes
// from Open-Meteo (keyless), place search from the Open-Meteo geocoder, coastlines from the
// world-atlas TopoJSON. The hero is a polar map of the live auroral oval, day/night terminator
// included, turned so your spot sits at the bottom.
// Storage: one ctx.store key per saved spot (`spot:<id>` → { id, name, admin, country, lat, lon,
// tz, at, example }) and `meta` → { seeded }. UI prefs (selected spot, a small offline copy of
// the Kp forecast / scales / solar wind) in ctx.state.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'au'
  root.innerHTML = ''

  // ── Constants & helpers ───────────────────────────────────────────────────
  const LOC = 'en-US'
  const SW = 'https://services.swpc.noaa.gov'
  const URLS = {
    kpf: SW + '/products/noaa-planetary-k-index-forecast.json',
    kp1: SW + '/json/planetary_k_index_1m.json',
    ov: SW + '/json/ovation_aurora_latest.json',
    sc: SW + '/products/noaa-scales.json',
    ws: SW + '/products/summary/solar-wind-speed.json',
    wm: SW + '/products/summary/solar-wind-mag-field.json',
    land: 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-110m.json'
  }
  const GEO = 'https://geocoding-api.open-meteo.com/v1/search'
  const WX = 'https://api.open-meteo.com/v1/forecast'
  const MAX_SPOTS = 12
  const DARK_ALT = -12 // sun altitude (°) below which the sky counts as dark
  const D2R = Math.PI / 180
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const num = (v) => { const n = typeof v === 'string' ? parseFloat(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const nf0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const nf1 = new Intl.NumberFormat(LOC, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const H3 = 3 * 3600e3
  // SWPC time tags are UTC without a zone ("2026-10-24T03:00:00" or "2026-10-24 03:00:00").
  const utc = (s) => { const m = /^(\d+)-(\d+)-(\d+)[T ](\d+):(\d+)(?::(\d+))?/.exec(String(s || '')); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : NaN }
  const fmtCache = new Map()
  const fmt = (tz, opts) => {
    const k = (tz || '') + JSON.stringify(opts)
    let f = fmtCache.get(k)
    if (!f) { try { f = new Intl.DateTimeFormat(LOC, { ...opts, timeZone: tz || undefined }) } catch { f = new Intl.DateTimeFormat(LOC, opts) } fmtCache.set(k, f) }
    return f
  }
  const tHour = (ms, tz) => fmt(tz, { hour: 'numeric' }).format(ms)
  const tClock = (ms, tz) => fmt(tz, { hour: 'numeric', minute: '2-digit' }).format(ms)
  const tDay = (ms, tz) => fmt(tz, { weekday: 'short' }).format(ms)
  const dayKey = (ms, tz) => fmt(tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago' }
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    aur: '<path d="M3 17c2.5-6 5-9 9-9s6.5 3 9 9"/><path d="M6 17c1.6-3.4 3.4-5 6-5s4.4 1.6 6 5"/><path d="M12 3v2M5.5 5.5l1.2 1.2M18.5 5.5l-1.2 1.2"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    right: '<path d="M9 6l6 6-6 6"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    cloud: '<path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.4 4.4 0 0 0 7 18z"/>',
    wind: '<path d="M3 8h10.5a2.5 2.5 0 1 0-2.5-2.5M3 12h15.5a2.5 2.5 0 1 1-2.5 2.5M3 16h7"/>',
    alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>'
  }

  // Kp activity levels (NOAA wording) with their colour.
  const LEVELS = [
    { min: 0, name: 'Quiet', g: '', c: '#2fd59b' },
    { min: 3, name: 'Unsettled', g: '', c: '#9bd84a' },
    { min: 4, name: 'Active', g: '', c: '#f2c230' },
    { min: 5, name: 'Minor storm', g: 'G1', c: '#f6913b' },
    { min: 6, name: 'Moderate storm', g: 'G2', c: '#f0614e' },
    { min: 7, name: 'Strong storm', g: 'G3', c: '#e2385f' },
    { min: 8, name: 'Severe storm', g: 'G4', c: '#c23ad6' },
    { min: 9, name: 'Extreme storm', g: 'G5', c: '#8b4dff' }
  ]
  const ink = (hex) => { const n = parseInt(hex.slice(1), 16); const l = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255); return l > 150 ? '#0b1f17' : '#fff' }
  const level = (kp) => { let l = LEVELS[0]; for (const x of LEVELS) if (kp >= x.min - 0.17) l = x; return l }
  const G_TXT = { 0: 'No storm', 1: 'G1 Minor', 2: 'G2 Moderate', 3: 'G3 Strong', 4: 'G4 Severe', 5: 'G5 Extreme' }
  // 2.33 → "2+", 2.67 → "3−", 3 → "3" (the way NOAA writes Kp thirds)
  const kpThird = (k) => { const t = Math.round(k * 3); const b = Math.floor(t / 3), r = t % 3; return r === 0 ? String(b) : r === 1 ? b + '+' : (b + 1) + '−' }

  // Geomagnetic latitude (centred dipole, IGRF 2025 north pole ≈ 80.8°N 72.8°W) and the Kp at
  // which the oval's equatorward edge reaches it (≈ 66.5° − 2° per Kp: NOAA's rule of thumb).
  const MPOLE = { lat: 80.8 * D2R, lon: -72.8 * D2R }
  const magLat = (lat, lon) => Math.asin(clamp(Math.sin(lat * D2R) * Math.sin(MPOLE.lat) + Math.cos(lat * D2R) * Math.cos(MPOLE.lat) * Math.cos(lon * D2R - MPOLE.lon), -1, 1)) / D2R
  const kpNeeded = (lat, lon) => clamp((66.5 - Math.abs(magLat(lat, lon))) / 2, 0, 9.5)
  const kpNeedTxt = (k) => k >= 9.4 ? '9+' : k < 1 ? '≤1' : nf1.format(k)

  // Sun position (low-precision almanac, plenty for "is it dark here").
  function sunAt(ms) {
    const d = ms / 86400000 - 10957.5
    const g = (357.529 + 0.98560028 * d) * D2R
    const q = 280.459 + 0.98564736 * d
    const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R
    const e = (23.439 - 0.00000036 * d) * D2R
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L))
    const dec = Math.asin(Math.sin(e) * Math.sin(L))
    const gmst = ((280.46061837 + 360.98564736629 * d) % 360) * D2R
    return { dec, lon: ra - gmst } // sub-solar point (radians)
  }
  const sunAlt = (lat, lon, ms) => {
    const s = sunAt(ms)
    return Math.asin(clamp(Math.sin(lat * D2R) * Math.sin(s.dec) + Math.cos(lat * D2R) * Math.cos(s.dec) * Math.cos(lon * D2R - s.lon), -1, 1)) / D2R
  }
  // The current or next dark window at a place: { start, end, now, allDay } or { none }.
  function darkWindow(lat, lon, now) {
    const step = 10 * 60000
    const dark = (t) => sunAlt(lat, lon, t) < DARK_ALT
    if (dark(now)) {
      let s = now, e = now
      while (s > now - 24 * 3600e3 && dark(s - step)) s -= step
      while (e < now + 30 * 3600e3 && dark(e + step)) e += step
      if (s <= now - 24 * 3600e3 + step && e >= now + 30 * 3600e3 - step) return { start: now, end: now + 24 * 3600e3, now: true, allDay: true }
      return { start: s, end: e + step, now: true }
    }
    let s = now
    while (s < now + 30 * 3600e3 && !dark(s)) s += step
    if (s >= now + 30 * 3600e3) return { none: true }
    let e = s
    while (e < s + 24 * 3600e3 && dark(e + step)) e += step
    return { start: s, end: e + step, now: false }
  }

  // Example spots (coordinates as returned by the Open-Meteo geocoder): real live data,
  // flagged `example` so they can be removed in one tap.
  const EXAMPLES = [
    { id: '3133895', name: 'Tromsø', admin: 'Troms', country: 'Norway', lat: 69.6489, lon: 18.95508, tz: 'Europe/Oslo' },
    { id: '5861897', name: 'Fairbanks', admin: 'Alaska', country: 'United States', lat: 64.83778, lon: -147.71638, tz: 'America/Anchorage' },
    { id: '3413829', name: 'Reykjavik', admin: 'Capital Region', country: 'Iceland', lat: 64.13548, lon: -21.89541, tz: 'Atlantic/Reykjavik' },
    { id: '2650225', name: 'Edinburgh', admin: 'Scotland', country: 'United Kingdom', lat: 55.95206, lon: -3.19648, tz: 'Europe/London' },
    { id: '2163355', name: 'Hobart', admin: 'Tasmania', country: 'Australia', lat: -42.87936, lon: 147.32941, tz: 'Australia/Hobart' }
  ]

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  let selId = typeof st.sel === 'string' ? st.sel : null
  let spots = []
  const S = { kpf: 'loading', kp1: 'loading', ov: 'loading', sc: 'loading', wind: 'loading', cloud: 'idle' }
  const E = {}
  let kpf = null // [{ t, kp, o: 'observed'|'estimated'|'predicted' }]
  let kp1 = null // { t, kp }
  let ov = null // { grid: Uint8Array(360*181), obs, fc }
  let scales = null // [{ date, g }]
  let wind = null // { speed, bz, bt, t }
  let land = null // [[ [lon,lat], ... ], ...] rings
  let cloud = null // { pid, t: [], c: [] }
  let offline = false
  let alive = true
  let lastGlobal = 0
  let selBar = -1
  let storeErr = ''
  const shown = { kp: null, pct: null }
  if (st.cache && Array.isArray(st.cache.kpf)) {
    kpf = st.cache.kpf; scales = st.cache.sc || null; wind = st.cache.wind || null
    S.kpf = 'ok'; if (scales) S.sc = 'ok'; if (wind) S.wind = 'ok'; offline = true; lastGlobal = st.cache.at || 0
  }
  const savePrefs = () => { try { ctx.setState({ sel: selId, cache: kpf && !offline ? { kpf, sc: scales, wind, at: lastGlobal } : (st.cache || null) }) } catch {} }
  const selSpot = () => spots.find((p) => p.id === selId) || null

  // ── Timers + the single rAF loop (tweens + aurora shimmer; idle when still) ──
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const clearTimers = () => { for (const t of timers) clearTimeout(t); timers.clear() }
  const tweens = new Map()
  let raf = 0, shimmerUntil = 0
  function loop(now) {
    raf = 0
    if (!alive || ctx.paused) return
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    const shimmering = now < shimmerUntil
    drawMap(shimmering ? now : 0)
    if (tweens.size || shimmering) raf = requestAnimationFrame(loop)
  }
  const kick = () => { if (!raf && alive && !ctx.paused) raf = requestAnimationFrame(loop) }
  function tween(key, fromV, toV, apply, dur = 800) {
    if (reduced || ctx.paused || fromV == null || !Number.isFinite(fromV) || fromV === toV) { tweens.delete(key); apply(toV); return }
    tweens.set(key, { from: fromV, to: toV, apply, dur, start: 0 }); kick()
  }
  const flushTweens = () => { for (const t of tweens.values()) t.apply(t.to); tweens.clear() }
  const shimmer = (ms) => { if (reduced) { drawMap(0); return } shimmerUntil = performance.now() + ms; kick() }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.au{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.au>#au-app{overflow:hidden!important;overflow:clip!important;min-height:0}
#root.au *{max-width:none!important;overflow-wrap:normal}
#root.au svg,#root.au canvas{max-height:none!important}
#root.au button{min-width:0;min-height:0;overflow-wrap:normal;font-size:inherit}
#au-app{--acc:#1fcf95;--vio:#8b5cf6;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#au-app.light{--page:color-mix(in srgb,var(--tbg) 88%,#dfe7fb);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(20,24,70,.06),0 12px 30px -14px rgba(30,30,90,.28);--accTx:#078a62;--soft:color-mix(in srgb,var(--tx) 6%,transparent)}
#au-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 90%,#9aa6ff);--line:rgba(255,255,255,.08);--shadow:none;--accTx:#5ef0c0;--soft:rgba(255,255,255,.07)}
#au-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#au-app button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s}
#au-app button:active{transform:scale(.96)}
#root.au #au-app .ib{width:44px;height:44px;min-height:44px;border-radius:14px;display:grid;place-items:center;flex:0 0 44px}
#au-app .ib:active{background:var(--soft)}
#au-app .spin svg{animation:au-spin .9s linear infinite}
#au-app .top{display:flex;align-items:center;gap:6px;padding:12px 10px 2px 12px;flex:0 0 auto}
#root.au #au-app .where{flex:1;min-width:0;display:flex;align-items:center;gap:10px;min-height:52px;padding:4px 8px;border-radius:16px;text-align:left}
#au-app .where:active{background:var(--soft)}
#au-app .logo{width:38px;height:38px;flex:0 0 38px;border-radius:13px;display:grid;place-items:center;color:#d9fff1;background:linear-gradient(150deg,#1fcf95 0%,#2a7fd8 55%,#7a4df0 100%);box-shadow:0 6px 16px -6px rgba(90,70,230,.6)}
#au-app .where .wt{min-width:0;flex:1}
#au-app .where h1{margin:0;font-size:22px;font-weight:800;letter-spacing:-.025em;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:4px}
#au-app .where h1 .cv{opacity:.45;display:inline-flex;flex:0 0 auto}
#au-app .where .sub{font-size:12.5px;font-weight:600;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:6px}
#au-app .dot{width:7px;height:7px;border-radius:50%;flex:0 0 7px;background:var(--acc);box-shadow:0 0 0 3px color-mix(in srgb,var(--acc) 22%,transparent)}
#au-app .dot.off{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.22)}
#au-app .dot.wait{background:color-mix(in srgb,var(--tx) 30%,transparent);box-shadow:none}
#au-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:6px 16px max(24px,env(safe-area-inset-bottom))}
#au-app .card{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);margin-bottom:14px;padding:15px 16px}
#au-app h2{margin:0;font-size:17px;font-weight:800;letter-spacing:-.015em}
#au-app .chips{display:flex;gap:8px;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;margin:0 -16px 12px;padding:2px 16px 4px;touch-action:pan-x pan-y}
#au-app .chips::-webkit-scrollbar{display:none}
#root.au #au-app .chip{flex:0 0 auto;display:inline-flex;align-items:center;gap:7px;min-height:40px;padding:0 13px 0 12px;border-radius:999px;background:var(--card);box-shadow:var(--shadow);border:1px solid var(--line);font-size:14.5px;font-weight:700;white-space:nowrap}
#au-app .chip .cv{font-weight:800;color:var(--accTx)}
#root.au #au-app .chip.on{background:#0c1233;color:#eef1ff;border-color:transparent}
#root.au #au-app.dark .chip.on{background:#eef1ff;color:#0c1233}
#au-app .chip.on .cv{color:#3ff0b4}
#root.au #au-app.dark .chip.on .cv{color:#078a62}
#root.au #au-app .chip.add{color:var(--accTx);gap:4px;padding:0 14px 0 10px}
#au-app .ex,#au-app .warn{display:flex;align-items:center;gap:10px;padding:10px 8px 10px 14px;border-radius:16px;margin-bottom:12px;font-size:13px;font-weight:600;line-height:1.35}
#au-app .ex{background:color-mix(in srgb,var(--acc) 12%,transparent)}
#au-app .warn{background:rgba(245,158,11,.14);color:color-mix(in srgb,#b45309 70%,var(--tx))}
#au-app.dark .warn{color:#fcd34d}
#au-app .ex span,#au-app .warn span{flex:1;min-width:0}
#au-app .ex b{font-weight:800;color:var(--accTx)}
#root.au #au-app .ex button,#root.au #au-app .warn button{min-height:36px;padding:0 12px;border-radius:11px;font-size:13.5px;font-weight:750;white-space:nowrap;background:color-mix(in srgb,var(--acc) 15%,transparent);color:var(--accTx)}
#root.au #au-app .warn button{background:rgba(245,158,11,.2);color:inherit}
/* hero: always a night sky */
#au-app .hero{position:relative;overflow:hidden;border-radius:26px;margin-bottom:14px;color:#eef2ff;background:radial-gradient(130% 80% at 50% 0%,#17204f 0%,#0a0f2c 52%,#05071a 100%);box-shadow:0 18px 40px -18px rgba(20,16,90,.65);border:1px solid rgba(255,255,255,.07)}
#au-app .hh{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:14px 16px 0}
#au-app .hh .k{font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:rgba(214,224,255,.62);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#au-app .hh .k b{color:#7dfcd0;font-weight:800}
#au-app .live{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;font-weight:750;color:rgba(214,224,255,.7);white-space:nowrap}
#au-app .live i{width:6px;height:6px;border-radius:50%;background:#3ff0b4;box-shadow:0 0 8px #3ff0b4}
#au-app .mapw{position:relative;margin:2px 0 0;touch-action:pan-y;cursor:pointer}
#root.au #au-app .mapw canvas{display:block;width:100%;height:296px}
#au-app .mapmsg{position:absolute;left:0;right:0;bottom:16px;display:flex;justify-content:center;pointer-events:none}
#au-app .mapmsg span{pointer-events:auto;display:inline-flex;align-items:center;gap:8px;padding:8px 8px 8px 14px;border-radius:14px;background:rgba(8,12,40,.78);font-size:13px;font-weight:650;color:#dfe5ff;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
#root.au #au-app .mapmsg button{min-height:34px;padding:0 12px;border-radius:10px;background:rgba(255,255,255,.12);font-size:13px;font-weight:750}
#au-app .hint{position:absolute;right:16px;top:2px;font-size:10.5px;font-weight:700;color:rgba(214,224,255,.42);pointer-events:none}
#au-app .hi{padding:2px 16px 16px}
#au-app .hrow{display:flex;align-items:flex-end;gap:14px}
#au-app .pct{font-size:76px;font-weight:800;letter-spacing:-.055em;line-height:.9;font-family:"SF Pro Rounded",-apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:linear-gradient(180deg,#b6ffe6 0%,#3ff0b4 55%,#19b58a 100%);-webkit-background-clip:text;background-clip:text;color:transparent;white-space:nowrap}
#au-app .pct small{font-size:34px;letter-spacing:-.02em;margin-left:2px}
#au-app .hv{padding-bottom:6px;min-width:0;flex:1}
#au-app .vd{display:inline-flex;align-items:center;gap:6px;font-size:13.5px;font-weight:800;padding:5px 11px;border-radius:999px;color:#06251a;background:var(--vc,#3ff0b4);white-space:nowrap}
#au-app .hv .s{font-size:12.5px;font-weight:600;color:rgba(214,224,255,.66);margin-top:7px;line-height:1.35}
#au-app .hst{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:14px}
#au-app .hst>div{padding:9px 11px;border-radius:14px;background:rgba(255,255,255,.07);min-width:0}
#au-app .hst .k{overflow:hidden;text-overflow:ellipsis;font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:rgba(214,224,255,.55);white-space:nowrap}
#au-app .hst .v{font-size:17px;font-weight:800;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#au-app .hst .v small{font-size:11.5px;font-weight:650;color:rgba(214,224,255,.55);margin-left:3px}
#au-app .cta{padding:4px 16px 18px;text-align:center}
#au-app .cta h3{margin:0 0 4px;font-size:19px;font-weight:800;letter-spacing:-.01em}
#au-app .cta p{margin:0 auto 12px;font-size:13.5px;line-height:1.45;color:rgba(214,224,255,.7);max-width:26em}
#au-app .tries{display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
#root.au #au-app .tries button{min-height:40px;padding:0 14px;border-radius:999px;font-size:14px;font-weight:700;background:rgba(255,255,255,.1);white-space:nowrap}
#root.au #au-app .tries button.pri{background:#3ff0b4;color:#06251a}
/* kp card */
#root.au #au-app .kpc{display:block;width:100%;text-align:left}
#au-app .kph{display:flex;align-items:center;justify-content:space-between;gap:8px}
#au-app .kph .more{display:inline-flex;align-items:center;gap:2px;font-size:13px;font-weight:700;color:var(--accTx);white-space:nowrap}
#au-app .kpb{display:flex;align-items:flex-end;gap:12px;margin:8px 0 10px}
#au-app .kpb .v{font-size:54px;font-weight:800;letter-spacing:-.05em;line-height:.92}
#au-app .kpb .l{padding-bottom:5px;min-width:0}
#au-app .kpb .lv{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:800;padding:4px 10px;border-radius:999px;color:var(--li,#fff);background:var(--lc);white-space:nowrap}
#au-app .kpb .t{font-size:12.5px;font-weight:600;margin-top:6px;white-space:nowrap}
#au-app .seg9{position:relative;display:flex;gap:3px;height:10px;margin:0 0 4px}
#au-app .seg9 i{flex:1;border-radius:3px;background:var(--c);opacity:.28;transition:opacity .4s}
#au-app .seg9 i.on{opacity:1}
#au-app .seg9l{position:relative;height:14px;font-size:10.5px;font-weight:700;margin:0 0 2px}
#au-app .seg9l span{position:absolute;top:0;transform:translateX(-50%);white-space:nowrap}
#au-app .seg9l span:first-child{transform:none}
#au-app .seg9l span:last-child{transform:translateX(-100%)}
#au-app .wnd{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}
#au-app .wnd>div{padding:9px 11px;border-radius:14px;background:var(--soft);min-width:0}
#au-app .wnd .k{display:flex;align-items:center;gap:4px;font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;white-space:nowrap}
#au-app .wnd .v{font-size:17px;font-weight:800;margin-top:3px;white-space:nowrap}
#au-app .wnd .v small{font-size:11px;font-weight:650;opacity:.55;margin-left:2px}
#au-app .wnd .n{font-size:11px;font-weight:700;margin-top:1px;white-space:nowrap}
/* tonight */
#au-app .tn .th{display:flex;align-items:center;justify-content:space-between;gap:8px}
#au-app .tn .vb{display:flex;align-items:center;gap:12px;margin:12px 0 8px}
#au-app .tn .ring{width:52px;height:52px;flex:0 0 52px;border-radius:16px;display:grid;place-items:center;color:#fff;background:var(--vc)}
#au-app .tn .vt{font-size:21px;font-weight:800;letter-spacing:-.02em}
#au-app .tn .vs{font-size:13px;font-weight:600;margin-top:2px;line-height:1.35}
#au-app .tl{display:flex;flex-direction:column;gap:7px;margin-top:10px}
#au-app .tl>div{display:flex;align-items:center;gap:10px;font-size:13.5px;font-weight:600;line-height:1.3}
#au-app .tl .ic{width:30px;height:30px;flex:0 0 30px;border-radius:10px;display:grid;place-items:center;background:var(--soft);color:var(--accTx)}
#au-app .tl b{font-weight:800}
#au-app .cb{display:flex;align-items:flex-end;gap:2px;height:44px;margin:12px 0 2px}
#au-app .cb i{flex:1;border-radius:3px 3px 1px 1px;background:color-mix(in srgb,var(--tx) 22%,transparent);min-height:3px}
#au-app .cb i.clr{background:var(--acc)}
#au-app .cbl{display:flex;justify-content:space-between;font-size:11px;font-weight:650}
/* forecast */
#au-app .fch{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
#au-app .fch .rd{text-align:right;font-size:12.5px;font-weight:650;white-space:nowrap;min-height:36px}
#au-app .fch .rd b{font-size:17px;font-weight:800;color:var(--tx)}
#au-app .plot{position:relative;height:150px;margin:8px 0 0;touch-action:pan-y;cursor:pointer}
#root.au #au-app .plot svg{display:block;width:100%;height:150px;overflow:visible}
#au-app .lg{display:flex;flex-wrap:wrap;gap:12px;font-size:11.5px;font-weight:650;margin-top:8px}
#au-app .lg span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
#au-app .lg i{width:10px;height:10px;border-radius:3px;display:inline-block}
#au-app .dh{font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;margin:14px 2px 0}
#au-app .days{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:7px}
#au-app .days>div{padding:10px 11px;border-radius:15px;background:var(--soft);min-width:0}
#au-app .days .d{font-size:12px;font-weight:800;letter-spacing:.03em;text-transform:uppercase}
#au-app .days .v{font-size:20px;font-weight:800;margin-top:3px;letter-spacing:-.02em;white-space:nowrap}
#au-app .days .v small{font-size:10.5px;font-weight:650;opacity:.55;margin-left:3px;letter-spacing:0}
#au-app .days .g{display:inline-block;font-size:11px;font-weight:800;padding:2px 7px;border-radius:7px;margin-top:5px;color:var(--ci,#fff);background:var(--c);white-space:nowrap}
#au-app .foot{font-size:11.5px;line-height:1.5;text-align:center;margin:14px 10px 4px}
/* states */
#au-app .sk{display:block;border-radius:12px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--tx) 11%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:au-sh 1.3s linear infinite}
#au-app .hero .sk{background:linear-gradient(90deg,rgba(255,255,255,.06) 0%,rgba(255,255,255,.14) 50%,rgba(255,255,255,.06) 100%);background-size:200% 100%}
#au-app .err{padding:14px 4px;text-align:center;font-size:13.5px;font-weight:600;line-height:1.45}
#au-app .err b{display:block;font-size:16px;font-weight:800;margin-bottom:2px}
#root.au #au-app .btn{min-height:44px;padding:0 18px;border-radius:14px;font-size:15px;font-weight:750;background:var(--acc);color:#06251a;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:6px;margin-top:10px}
#root.au #au-app .btn.sec{background:color-mix(in srgb,var(--acc) 14%,transparent);color:var(--accTx)}
#au-app .in{animation:au-in .45s cubic-bezier(.2,.9,.25,1) both}
/* sheets */
#au-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#au-app .scrim{position:absolute;inset:0;background:rgba(6,8,30,.5);opacity:0;transition:opacity .28s}
#root.au #au-app .sheet{max-height:90%!important}
#au-app .sheet{position:relative;width:100%;overflow:hidden;display:flex;flex-direction:column;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding-bottom:max(12px,env(safe-area-inset-bottom))}
#au-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#a6b0ff)}
#au-app .layer.open .scrim{opacity:1}
#au-app .layer.open .sheet{transform:translateY(0)}
#au-app .sheet.drag{transition:none}
#au-app .grab{display:flex;justify-content:center;padding:8px 0 2px;touch-action:none}
#au-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#au-app .shh{display:flex;align-items:center;justify-content:space-between;padding:0 8px 0 18px;touch-action:none}
#au-app .shh h3{margin:0;font-size:18px;font-weight:800;letter-spacing:-.01em}
#au-app .shb{overflow:auto;overscroll-behavior:contain;padding:4px 16px 8px;min-height:0;flex:1 1 auto}
#au-app .srch{position:relative;margin:4px 0 6px}
#au-app .srch svg{position:absolute;left:13px;top:50%;transform:translateY(-50%);opacity:.5}
#au-app .srch input{width:100%;min-height:48px;border-radius:15px;border:1.5px solid transparent;background:var(--soft);color:var(--tx);padding:0 14px 0 40px;font:inherit;font-size:16px;outline:none;-webkit-appearance:none;appearance:none}
#au-app .srch input::-webkit-search-cancel-button{-webkit-appearance:none;display:none}
#au-app .srch input:focus{border-color:color-mix(in srgb,var(--acc) 60%,transparent)}
#au-app .grp{display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;margin:12px 4px 4px;min-height:28px}
#root.au #au-app .grp button{min-height:30px;padding:0 8px;border-radius:9px;font-size:12.5px;font-weight:750;letter-spacing:0;text-transform:none;color:var(--accTx)}
#au-app .pr{display:flex;align-items:center;gap:4px;border-radius:15px}
#au-app .pr.sel{background:color-mix(in srgb,var(--acc) 11%,transparent)}
#root.au #au-app .pr .pk{flex:1;min-width:0;display:flex;align-items:center;gap:12px;min-height:58px;padding:6px 8px 6px 10px;text-align:left;font-size:15px;border-radius:15px}
#au-app .pr .pk:active{transform:none;background:var(--soft)}
#au-app .pr .pl{flex:1;min-width:0}
#au-app .pr .pc{font-weight:800;font-size:15.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#au-app .pr .pn{font-size:12.5px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
#au-app .pr .av{flex:0 0 auto;text-align:right;line-height:1.15}
#au-app .pr .av b{display:block;font-size:16px;font-weight:800;color:var(--accTx)}
#au-app .pr .av small{font-size:11px;font-weight:650}
#au-app .pr .gl{width:38px;height:38px;flex:0 0 38px;border-radius:12px;display:grid;place-items:center;background:var(--soft);color:var(--accTx)}
#root.au #au-app .pr .rm{width:44px;height:44px;min-height:44px;border-radius:12px;display:grid;place-items:center;color:color-mix(in srgb,var(--tx) 40%,transparent);flex:0 0 44px}
#au-app .pr .rm:active{background:rgba(229,72,77,.12);color:#e5484d}
#au-app .exb{font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 6px;border-radius:6px;background:color-mix(in srgb,var(--acc) 15%,transparent);color:var(--accTx);margin-left:6px;vertical-align:2px}
#au-app .none{text-align:center;padding:22px 0;font-size:14px}
#au-app .lad{display:flex;flex-direction:column;gap:4px;margin:6px 0 10px}
#au-app .lad>div{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:12px;font-size:13.5px;font-weight:600}
#au-app .lad>div.here{background:color-mix(in srgb,var(--acc) 13%,transparent)}
#au-app .lad .kb{width:34px;height:28px;flex:0 0 34px;border-radius:9px;display:grid;place-items:center;font-weight:800;color:var(--ci,#fff);background:var(--c)}
#au-app .lad .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#au-app .lad .la{font-weight:750;white-space:nowrap}
#au-app .pab{font-size:14px;line-height:1.5;margin:6px 2px 10px}
#au-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;min-height:52px;border-radius:16px;background:#0c1233;color:#eef1ff;font-size:14px;font-weight:650;box-shadow:0 12px 30px rgba(0,0,0,.3);transform:translateY(20px);opacity:0;pointer-events:none;transition:transform .3s cubic-bezier(.2,.9,.25,1),opacity .25s}
#au-app.dark .toast{background:#eef1ff;color:#0c1233}
#au-app .toast.show{transform:none;opacity:1;pointer-events:auto}
#au-app .toast span{flex:1;min-width:0}
#root.au #au-app .toast button{min-height:40px;padding:0 14px;border-radius:12px;font-size:14.5px;font-weight:800;color:#3ff0b4;white-space:nowrap}
#root.au #au-app.dark .toast button{color:#078a62}
#au-app .toast button:empty{display:none}
@keyframes au-sh{0%{background-position:200% 0}100%{background-position:-200% 0}}
@keyframes au-spin{to{transform:rotate(360deg)}}
@keyframes au-in{from{opacity:0;transform:translateY(10px)}}
@media (prefers-reduced-motion:reduce){#au-app *{animation:none!important;transition:none!important}}
`
  root.appendChild(style)
  const app = document.createElement('div')
  app.id = 'au-app'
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
  <button class="where" data-act="spots" aria-label="Choose a spot">
    <span class="logo">${svg(I.aur, 21, 2.1)}</span>
    <span class="wt"><h1><span data-r="name">Aurora Watch</span><span class="cv">${svg(I.chev, 16, 2.6)}</span></h1>
    <span class="sub mut"><span class="dot wait" data-r="dot"></span><span data-r="src">Reading NOAA space weather…</span></span></span>
  </button>
  <button class="ib" data-act="refresh" aria-label="Refresh">${svg(I.refresh, 20)}</button>
</div>
<div class="scroll" data-r="scroll">
  <div class="chips" data-r="chips"></div>
  <div data-r="banner"></div>
  <section class="hero">
    <div class="hh"><span class="k" data-r="hk">Auroral oval · now</span><span class="live" data-r="live"></span></div>
    <div class="mapw" data-r="mapw"><canvas data-r="map" style="height:296px" aria-label="Map of the auroral oval"></canvas><span class="hint" data-r="hint"></span><div class="mapmsg" data-r="mapmsg"></div></div>
    <div class="hi" data-r="hi"></div>
  </section>
  <section data-r="tonight"></section>
  <section class="card" data-r="kp"></section>
  <section class="card" data-r="fc"></section>
  <div class="foot mut">Data: NOAA Space Weather Prediction Center (OVATION aurora model, planetary K-index, 3-day forecast, solar wind) and Open-Meteo cloud cover. Odds are model estimates, not guarantees.</div>
</div>
<div class="toast" role="status"><span></span><button></button></div>`
  const $ = (s, el = app) => el.querySelector(s)
  const R = (k) => $(`[data-r=${k}]`)
  const scroller = R('scroll')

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
  toastEl.querySelector('button').addEventListener('click', () => { const a = toastAct; toastAct = null; toastEl.classList.remove('show'); a?.() })

  // ── Data ──────────────────────────────────────────────────────────────────
  async function http(url, cacheSeconds) {
    const res = await ctx.data.http({ url, cacheSeconds, timeoutMs: 15000 })
    if (!res || res.status < 200 || res.status >= 300) throw new Error(res?.status ? `${url.includes('swpc.noaa') ? 'NOAA' : url.includes('open-meteo') ? 'Open-Meteo' : 'The server'} answered ${res.status}. Try again in a moment.` : 'No response from the server.')
    let d = res.data
    if (d == null && res.text) { try { d = JSON.parse(res.text) } catch {} }
    if (d == null) throw new Error('The data came back in an unexpected format.')
    return d
  }
  // Accept the current object rows and the older [header, ...rows] array shape.
  const rows = (d) => {
    if (!Array.isArray(d)) return []
    if (Array.isArray(d[0])) { const h = d[0].map((x) => String(x)); return d.slice(1).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]]))) }
    return d
  }
  const parseKpf = (d) => rows(d).map((r) => ({ t: utc(r.time_tag), kp: num(r.kp ?? r.Kp), o: String(r.observed || 'predicted') })).filter((r) => Number.isFinite(r.t) && r.kp != null).sort((a, b) => a.t - b.t)
  function parseOv(d) {
    const c = d?.coordinates
    if (!Array.isArray(c) || c.length < 1000) throw new Error('The aurora model returned no grid.')
    const grid = new Uint8Array(360 * 181)
    for (const p of c) {
      const lo = ((Math.round(p[0]) % 360) + 360) % 360, la = Math.round(p[1]) + 90
      if (la >= 0 && la <= 180) grid[lo * 181 + la] = clamp(p[2] | 0, 0, 100)
    }
    return { grid, obs: Date.parse(d['Observation Time']) || Date.now(), fc: Date.parse(d['Forecast Time']) || NaN }
  }
  const gv = (g, lon, lat) => g[(((Math.round(lon) % 360) + 360) % 360) * 181 + clamp(Math.round(lat) + 90, 0, 180)]
  // Overhead odds at a place, and the best odds within ~8° poleward (seen low on the horizon).
  function chanceAt(lat, lon) {
    if (!ov) return null
    const over = gv(ov.grid, lon, lat)
    const dir = lat >= 0 ? 1 : -1
    let hz = 0
    for (let dl = 1; dl <= 8; dl++) for (let dn = -4; dn <= 4; dn++) hz = Math.max(hz, gv(ov.grid, lon + dn, lat + dir * dl))
    return { over, hz }
  }
  const kpNow = () => {
    if (kp1) return kp1.kp
    if (!kpf) return null
    const now = Date.now(); const cur = kpf.filter((r) => r.t <= now && r.o !== 'predicted').pop()
    return cur ? cur.kp : null
  }

  async function loadGlobal(force) {
    const cs = force ? 60 : 240
    lastGlobal = Date.now()
    if (!kpf) S.kpf = 'loading'
    if (!ov) S.ov = 'loading'
    paintAll()
    const jobs = [
      http(URLS.kpf, force ? 120 : 900).then((d) => { const p = parseKpf(d); if (!p.length) throw new Error('No Kp values in the forecast.'); kpf = p; S.kpf = 'ok'; offline = false }, (e) => { E.kpf = e.message; if (!kpf) S.kpf = 'error'; else offline = true }),
      http(URLS.kp1, cs).then((d) => { const r = rows(d); const last = r[r.length - 1]; const k = num(last?.estimated_kp ?? last?.kp_index); if (k == null) throw new Error('no kp'); kp1 = { t: utc(last.time_tag), kp: k }; S.kp1 = 'ok' }, () => { S.kp1 = 'error' }),
      http(URLS.ov, cs).then((d) => { ov = parseOv(d); S.ov = 'ok'; buildAurora(); shimmer(6000) }, (e) => { E.ov = e.message; if (!ov) S.ov = 'error' }),
      http(URLS.sc, force ? 120 : 900).then((d) => {
        scales = ['1', '2', '3'].map((k) => d?.[k] && { date: d[k].DateStamp, g: num(d[k].G?.Scale) ?? 0 }).filter(Boolean); S.sc = 'ok'
      }, () => { if (!scales) S.sc = 'error' }),
      Promise.all([http(URLS.ws, cs), http(URLS.wm, cs)]).then(([a, b]) => {
        const s = rows(a)[0] || {}, m = rows(b)[0] || {}
        wind = { speed: num(s.proton_speed ?? s.WindSpeed), bz: num(m.bz_gsm ?? m.Bz), bt: num(m.bt ?? m.Bt), t: Date.parse(m.time_tag || s.time_tag) || Date.now() }; S.wind = 'ok'
      }, () => { if (!wind) S.wind = 'error' })
    ]
    await Promise.all(jobs)
    if (!alive) return
    savePrefs()
    paintAll()
  }
  async function loadLand() {
    try {
      const topo = await http(URLS.land, 86400)
      land = decodeTopo(topo)
      if (alive) { buildBase(); drawMap(0) }
    } catch { /* coastlines are decoration: the oval still reads without them */ }
  }
  function decodeTopo(t) {
    const tr = t.transform; const sc = tr?.scale || [1, 1], tl = tr?.translate || [0, 0]
    const arcs = (t.arcs || []).map((a) => { let x = 0, y = 0; return a.map((p) => { if (tr) { x += p[0]; y += p[1] } else { x = p[0]; y = p[1] } return [x * sc[0] + tl[0], y * sc[1] + tl[1]] }) })
    const ring = (ids) => { const out = []; for (const i of ids) { const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i]; if (a) out.push(...(out.length ? a.slice(1) : a)) } return out }
    const res = []
    for (const g of t.objects?.land?.geometries || []) {
      const polys = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : []
      for (const p of polys) for (const r of p) res.push(ring(r))
    }
    return res
  }
  let cloudSeq = 0
  async function loadCloud() {
    const p = selSpot()
    if (!p) return
    const seq = ++cloudSeq
    S.cloud = 'loading'; paintTonight()
    try {
      const d = await http(`${WX}?latitude=${p.lat.toFixed(3)}&longitude=${p.lon.toFixed(3)}&hourly=cloud_cover&forecast_days=3&past_days=1&timeformat=unixtime&timezone=GMT`, 1800)
      if (seq !== cloudSeq || !alive) return
      const t = d?.hourly?.time, c = d?.hourly?.cloud_cover
      if (!Array.isArray(t) || !Array.isArray(c)) throw new Error('No cloud forecast for this spot.')
      cloud = { pid: p.id, t: t.map((x) => x * 1000), c }
      S.cloud = 'ok'
    } catch (e) {
      if (seq !== cloudSeq) return
      E.cloud = e.message; S.cloud = 'error'
    }
    if (alive) paintTonight()
  }

  // ── Store ─────────────────────────────────────────────────────────────────
  async function loadStore() {
    let list = []
    storeErr = ''
    try { list = await ctx.store.list() } catch (e) { storeErr = String(e?.message || 'Storage unavailable').replace(/[.\s]+$/, '') }
    const seeded = list.some((r) => r.key === 'meta' && r.value?.seeded)
    spots = list.filter((r) => r.key.startsWith('spot:') && r.value && Number.isFinite(r.value.lat)).map((r) => r.value).sort((a, b) => (a.at || 0) - (b.at || 0))
    if (!seeded && !spots.length) {
      const t0 = Date.now()
      spots = EXAMPLES.map((p, i) => ({ ...p, at: t0 + i, example: true }))
      if (!storeErr) { try { await Promise.all([...spots.map((p) => ctx.store.put('spot:' + p.id, p)), ctx.store.put('meta', { seeded: true })]) } catch {} }
    }
    if (!selSpot()) selId = spots[0]?.id || null
  }
  async function retryStore() {
    const prev = selId; await loadStore(); if (!alive) return
    if (storeErr) { toast("Still can't reach your saved spots."); paintBanner(); return }
    if (prev !== selId) { cloud = null; S.cloud = 'idle'; afterSelect() } paintAll()
  }
  function addSpot(r) {
    const id = String(r.id)
    if (!spots.find((p) => p.id === id)) {
      if (spots.length >= MAX_SPOTS) { toast(`You can keep up to ${MAX_SPOTS} spots. Remove one first.`); return }
      const p = { id, name: r.name, admin: r.admin1 || '', country: r.country || '', lat: num(r.latitude), lon: num(r.longitude), tz: r.timezone || '', at: Date.now() }
      if (p.lat == null || p.lon == null) return
      spots.push(p)
      ctx.store.put('spot:' + id, p).catch(() => toast("Couldn't save this spot. It will be gone after a reload."))
      ctx.store.put('meta', { seeded: true }).catch(() => {})
    }
    selectSpot(id)
    closeSheet()
  }
  function removeSpot(id) {
    const i = spots.findIndex((p) => p.id === id)
    if (i < 0) return
    const [p] = spots.splice(i, 1)
    ctx.store.delete('spot:' + id).catch(() => {})
    if (selId === id) { selId = spots[0]?.id || null; cloud = null; S.cloud = 'idle'; afterSelect() }
    paintAll(); paintSpotList()
    toast(`${p.name} removed`, 'Undo', () => {
      if (spots.find((x) => x.id === p.id)) return
      spots.push(p); spots.sort((a, b) => (a.at || 0) - (b.at || 0))
      ctx.store.put('spot:' + p.id, p).catch(() => {})
      selectSpot(p.id); paintSpotList()
    })
  }
  function removeExamples() {
    const ex = spots.filter((p) => p.example)
    if (!ex.length) return
    spots = spots.filter((p) => !p.example)
    ex.forEach((p) => ctx.store.delete('spot:' + p.id).catch(() => {}))
    if (!selSpot()) { selId = spots[0]?.id || null; cloud = null; S.cloud = 'idle'; afterSelect() }
    paintAll(); paintSpotList()
    toast(`${ex.length} example spot${ex.length > 1 ? 's' : ''} removed`, 'Undo', () => {
      ex.forEach((p) => { if (!spots.find((x) => x.id === p.id)) { spots.push(p); ctx.store.put('spot:' + p.id, p).catch(() => {}) } })
      spots.sort((a, b) => (a.at || 0) - (b.at || 0))
      if (!selSpot()) selId = ex[0].id
      afterSelect(); paintAll(); paintSpotList()
    })
  }
  function selectSpot(id) {
    if (selId === id && selSpot()) { paintAll(); return }
    selId = id; selBar = -1; cloud = null; S.cloud = 'idle'
    afterSelect(); paintAll()
    scroller.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
  }
  function afterSelect() { savePrefs(); buildBase(); buildAurora(); shimmer(4500); if (selSpot()) loadCloud() }

  // ── Polar map ─────────────────────────────────────────────────────────────
  const mapCv = R('map'), mapW = R('mapw')
  const g = mapCv.getContext('2d')
  const MINLAT = 28
  let M = { w: 0, h: 0, dpr: 1, cx: 0, cy: 0, r: 0, lon0: 0, south: false }
  let baseCv = null, aurCv = null, stars = []
  function view() {
    const p = selSpot()
    return { lon0: p ? p.lon : 15, south: p ? p.lat < 0 : false }
  }
  function proj(lat, lon) {
    const a = M.south ? -lat : lat
    const r = (90 - a) / (90 - MINLAT) * M.r
    const dl = (lon - M.lon0) * D2R
    return [M.cx + (M.south ? -1 : 1) * r * Math.sin(dl), M.cy + r * Math.cos(dl)]
  }
  function sizeMap() {
    const w = Math.round(mapW.clientWidth || 358), h = 296
    const dpr = Math.min(2.5, window.devicePixelRatio || 1)
    const v = view()
    M = { w, h, dpr, cx: w / 2, cy: h / 2 - 6, r: Math.min(w / 2 - 22, h / 2 - 16), lon0: v.lon0, south: v.south }
    mapCv.width = Math.round(w * dpr); mapCv.height = Math.round(h * dpr)
    let s = 11; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 }
    stars = Array.from({ length: 70 }, () => ({ x: rnd() * w, y: rnd() * h, r: 0.4 + rnd() * 1.1, a: 0.2 + rnd() * 0.6, ph: rnd() * 6.28 }))
  }
  const mk = () => { const c = document.createElement('canvas'); c.width = mapCv.width; c.height = mapCv.height; const x = c.getContext('2d'); x.setTransform(M.dpr, 0, 0, M.dpr, 0, 0); return [c, x] }
  function buildBase() {
    if (!mapCv.width) sizeMap()
    const v = view(); M.lon0 = v.lon0; M.south = v.south
    const [c, x] = mk()
    const { cx, cy, r } = M
    // ocean disk
    const og = x.createRadialGradient(cx, cy, 0, cx, cy, r)
    og.addColorStop(0, '#13214a'); og.addColorStop(1, '#0b1434')
    x.save(); x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fillStyle = og; x.fill(); x.clip()
    // land
    if (land) {
      x.beginPath()
      for (const ring of land) {
        let mx = -99
        for (const p of ring) mx = Math.max(mx, M.south ? -p[1] : p[1])
        if (mx < 0) continue
        ring.forEach((p, i) => { const q = proj(p[1], p[0]); i ? x.lineTo(q[0], q[1]) : x.moveTo(q[0], q[1]) })
        x.closePath()
      }
      x.fillStyle = '#1d2c58'; x.fill('evenodd')
      x.strokeStyle = 'rgba(150,175,255,.22)'; x.lineWidth = 0.8; x.stroke()
    }
    // day side: a soft wash where the sun is up (low-res field, smoothed up)
    const sun = sunAt(Date.now())
    const n = 64, img = x.createImageData(n, n)
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const px = (i + 0.5) / n * M.w, py = (j + 0.5) / n * M.h
      const dx = px - cx, dy = py - cy, rr = Math.hypot(dx, dy)
      const a = 90 - rr / r * (90 - MINLAT)
      const lat = (M.south ? -a : a) * D2R
      const lon = M.lon0 * D2R + Math.atan2((M.south ? -1 : 1) * dx, dy)
      const cz = Math.sin(lat) * Math.sin(sun.dec) + Math.cos(lat) * Math.cos(sun.dec) * Math.cos(lon - sun.lon)
      const k = clamp((cz + 0.1) / 0.2, 0, 1)
      const o = (j * n + i) * 4
      img.data[o] = 120; img.data[o + 1] = 160; img.data[o + 2] = 255; img.data[o + 3] = Math.round(k * 52)
    }
    const tmp = document.createElement('canvas'); tmp.width = n; tmp.height = n; tmp.getContext('2d').putImageData(img, 0, 0)
    x.imageSmoothingEnabled = true; x.drawImage(tmp, 0, 0, M.w, M.h)
    // graticule
    x.strokeStyle = 'rgba(255,255,255,.07)'; x.lineWidth = 1
    for (const la of [40, 50, 60, 70, 80]) { const rr = (90 - la) / (90 - MINLAT) * r; x.beginPath(); x.arc(cx, cy, rr, 0, 7); x.stroke() }
    for (let lo = 0; lo < 360; lo += 30) { const q = proj(M.south ? -MINLAT : MINLAT, lo); x.beginPath(); x.moveTo(cx, cy); x.lineTo(q[0], q[1]); x.stroke() }
    x.restore()
    // rim
    x.beginPath(); x.arc(cx, cy, r, 0, 7); x.strokeStyle = 'rgba(160,185,255,.22)'; x.lineWidth = 1.2; x.stroke()
    // ring labels
    x.font = '700 9.5px -apple-system,system-ui,sans-serif'; x.fillStyle = 'rgba(214,224,255,.4)'; x.textAlign = 'left'
    for (const la of [50, 70]) { const rr = (90 - la) / (90 - MINLAT) * r; x.fillText(la + '°' + (M.south ? 'S' : 'N'), cx + 4, cy - rr - 3) }
    x.textAlign = 'left'; x.fillText(M.south ? 'SOUTH POLE VIEW' : 'NORTH POLE VIEW', 16, 12)
    baseCv = c
  }
  // The OVATION grid as tiled 1°×1° cells (no additive pile-up), then a blurred copy under
  // it for the glow. Colour runs green → lime → rose with probability, like NOAA's own map.
  const ramp = (v) => {
    const t = clamp((v - 3) / 47, 0, 1)
    const stops = [[0, [40, 230, 150]], [0.35, [90, 255, 170]], [0.65, [210, 250, 90]], [1, [255, 80, 130]]]
    let i = 0; while (i < stops.length - 2 && t > stops[i + 1][0]) i++
    const [t0, c0] = stops[i], [t1, c1] = stops[i + 1], k = clamp((t - t0) / (t1 - t0), 0, 1)
    return [0, 1, 2].map((j) => Math.round(c0[j] + (c1[j] - c0[j]) * k))
  }
  function buildAurora() {
    if (!ov) { aurCv = null; return }
    if (!mapCv.width) sizeMap()
    const [sharp, x] = mk()
    const g0 = ov.grid
    for (let lo = 0; lo < 360; lo++) for (let la = MINLAT; la <= 90; la++) {
      const lat = M.south ? -la : la
      const v = g0[lo * 181 + lat + 90]
      if (v < 3) continue
      const c = ramp(v)
      x.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${clamp(0.18 + v / 28, 0, 0.95).toFixed(3)})`
      const a = proj(lat - 0.5, lo - 0.55), b = proj(lat - 0.5, lo + 0.55), cc = proj(lat + 0.5, lo + 0.55), d = proj(lat + 0.5, lo - 0.55)
      x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.lineTo(cc[0], cc[1]); x.lineTo(d[0], d[1]); x.closePath(); x.fill()
    }
    const [out, o] = mk()
    o.setTransform(1, 0, 0, 1, 0, 0)
    try { o.filter = `blur(${Math.round(7 * M.dpr)}px)` } catch {}
    o.globalAlpha = 0.95; o.drawImage(sharp, 0, 0)
    try { o.filter = `blur(${(1.4 * M.dpr).toFixed(1)}px)` } catch {}
    o.globalCompositeOperation = 'lighter'; o.globalAlpha = 0.45; o.drawImage(sharp, 0, 0)
    try { o.filter = 'none' } catch {}
    aurCv = out
  }
  function drawMap(now) {
    if (!mapCv.width) return
    const dpr = M.dpr
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, mapCv.width, mapCv.height)
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const tt = now / 1000
    for (const s of stars) {
      g.globalAlpha = now ? s.a * (0.6 + 0.4 * Math.sin(tt * 1.7 + s.ph)) : s.a
      g.fillStyle = '#dfe6ff'; g.beginPath(); g.arc(s.x, s.y, s.r, 0, 6.283); g.fill()
    }
    g.globalAlpha = 1
    if (baseCv) g.drawImage(baseCv, 0, 0, M.w, M.h)
    if (aurCv) {
      g.save(); g.globalCompositeOperation = 'lighter'
      if (now) {
        g.globalAlpha = 0.82 + 0.18 * Math.sin(tt * 2.3)
        g.drawImage(aurCv, 0, 0, M.w, M.h)
        g.translate(M.cx, M.cy); g.rotate(Math.sin(tt * 0.9) * 0.012); g.scale(1 + 0.008 * Math.sin(tt * 1.3), 1 + 0.008 * Math.sin(tt * 1.3)); g.translate(-M.cx, -M.cy)
        g.globalAlpha = 0.28 + 0.12 * Math.sin(tt * 3.1 + 1)
        g.drawImage(aurCv, 0, 0, M.w, M.h)
      } else g.drawImage(aurCv, 0, 0, M.w, M.h)
      g.restore()
    }
    const p = selSpot()
    if (p && Math.abs(p.lat) >= MINLAT - 2) {
      const [x, y] = proj(p.lat, p.lon)
      const ph = now ? (tt % 1.6) / 1.6 : 0.55
      g.strokeStyle = `rgba(255,255,255,${(0.7 * (1 - ph)).toFixed(3)})`; g.lineWidth = 1.5
      g.beginPath(); g.arc(x, y, 5 + ph * 12, 0, 6.283); g.stroke()
      g.fillStyle = '#ffffff'; g.beginPath(); g.arc(x, y, 4.2, 0, 6.283); g.fill()
      g.strokeStyle = '#0b1434'; g.lineWidth = 1.6; g.stroke()
      g.font = '800 12px -apple-system,system-ui,sans-serif'; g.textAlign = x > M.w - 80 ? 'right' : 'left'
      const lx = x + (g.textAlign === 'right' ? -10 : 10)
      g.lineWidth = 3; g.strokeStyle = 'rgba(8,12,40,.85)'; g.strokeText(p.name, lx, y + 4); g.fillStyle = '#fff'; g.fillText(p.name, lx, y + 4)
    }
  }

  // ── Painting ──────────────────────────────────────────────────────────────
  function paintAll() { paintHeader(); paintChips(); paintBanner(); paintHero(); paintTonight(); paintKp(); paintForecast() }
  function paintHeader() {
    const p = selSpot()
    R('name').textContent = p ? p.name : 'Aurora Watch'
    const k = kpNow()
    const dot = R('dot'), src = R('src')
    const loading = S.kpf === 'loading' && S.ov === 'loading'
    dot.className = 'dot' + (loading ? ' wait' : offline || S.ov === 'error' ? ' off' : '')
    src.textContent = loading ? 'Reading NOAA space weather…'
      : !kpf && !ov ? 'NOAA unreachable · tap Retry'
      : offline ? `Offline · saved ${lastGlobal ? ago(lastGlobal) : ''}`
        : [k != null ? `Kp ${nf1.format(k)}` : '', ov ? `model ${ago(ov.obs)}` : (S.ov === 'error' ? 'aurora map unavailable' : '')].filter(Boolean).join(' · ') || 'NOAA SWPC'
    R('live').innerHTML = ov && !offline ? `<i></i>Live · ${esc(tClock(ov.obs))}` : ''
  }
  function paintChips() {
    const box = R('chips')
    box.innerHTML = spots.map((p) => {
      const c = chanceAt(p.lat, p.lon)
      return `<button class="chip${p.id === selId ? ' on' : ''}" data-pick="${esc(p.id)}">${esc(p.name)}${c ? `<span class="cv">${c.over}%</span>` : ''}</button>`
    }).join('') + `<button class="chip add" data-act="add">${svg(I.plus, 17, 2.4)}Add spot</button>`
    const on = box.querySelector('.chip.on')
    if (on) { const l = on.offsetLeft - 16, r = on.offsetLeft + on.offsetWidth - box.clientWidth + 16; if (box.scrollLeft > l) box.scrollLeft = l; else if (box.scrollLeft < r) box.scrollLeft = r }
  }
  function paintBanner() {
    const exN = spots.filter((p) => p.example).length
    let h = ''
    if (storeErr) h += `<div class="warn">${svg(I.alert, 18)}<span>Your saved spots couldn't be loaded (${esc(storeErr)}). Showing examples for now.</span><button data-act="storeretry">Retry</button></div>`
    if (exN) h += `<div class="ex"><span><b>${exN} example spot${exN > 1 ? 's' : ''}</b> with live NOAA data. Add yours and clear these anytime.</span><button data-act="rmex">Remove</button></div>`
    R('banner').innerHTML = h
  }
  function verdictNow(c, alt) {
    if (!c) return { t: '—', vc: '#9aa3c7', s: '' }
    if (alt >= -6 && c.over >= 10) return { t: 'Active · too bright', vc: '#ffd36a' }
    if (c.over >= 50) return { t: 'Very likely overhead', vc: '#3ff0b4' }
    if (c.over >= 25) return { t: 'Good chance', vc: '#3ff0b4' }
    if (c.over >= 10) return { t: 'Possible', vc: '#b6f36a' }
    if (c.hz >= 10) return { t: 'Low on the horizon', vc: '#ffd36a' }
    if (c.over >= 3) return { t: 'Faint chance', vc: '#c6cdf0' }
    return { t: 'Unlikely right now', vc: '#a9b1d6' }
  }
  function paintHero() {
    const p = selSpot()
    R('hk').innerHTML = p ? `Oval · <b>${esc(p.name)}</b>` : 'Auroral oval · now'
    R('hint').textContent = ov && !reduced ? 'Tap to shimmer' : ''
    const msg = R('mapmsg')
    msg.innerHTML = S.ov === 'error' && !ov ? `<span>Aurora map unavailable<button data-act="retry">Retry</button></span>`
      : S.ov === 'loading' && !ov ? '<span>Loading the OVATION model…</span>' : ''
    const hi = R('hi')
    if (!p) {
      hi.innerHTML = `<div class="cta"><h3>Where are you watching from?</h3><p>Pick a spot to see the odds overhead, how strong the storm has to be there and tonight's dark, clear hours.</p>
<div class="tries"><button class="pri" data-act="add">${svg(I.search, 16, 2.4)} Search a place</button>${EXAMPLES.slice(0, 3).map((e) => `<button data-try="${e.id}">${esc(e.name)}</button>`).join('')}</div></div>`
      return
    }
    if (S.ov === 'loading' && !ov) {
      hi.innerHTML = `<div class="hrow"><span class="sk" style="width:120px;height:68px;border-radius:18px"></span><div class="hv"><span class="sk" style="width:120px;height:24px"></span><span class="sk" style="width:170px;height:14px;margin-top:9px"></span></div></div>
<div class="hst">${'<div><span class="sk" style="height:34px"></span></div>'.repeat(3)}</div>`
      return
    }
    const c = chanceAt(p.lat, p.lon)
    const alt = sunAlt(p.lat, p.lon, Date.now())
    const need0 = kpNeeded(p.lat, p.lon), k0 = kpNow()
    if (!c) {
      hi.innerHTML = `<div class="hst" style="margin-top:6px"><div><div class="k">Kp now</div><div class="v">${k0 != null ? nf1.format(k0) : '—'}</div></div>
<div><div class="k">Kp needed</div><div class="v">${kpNeedTxt(need0)}<small>est.</small></div></div>
<div><div class="k">Sky</div><div class="v">${alt < DARK_ALT ? 'Dark' : alt < 0 ? 'Twilight' : 'Daylight'}</div></div></div>`
      return
    }
    const sky = alt < DARK_ALT ? 'Dark' : alt < 0 ? 'Twilight' : 'Daylight'
    const v = verdictNow(c, alt)
    const need = kpNeeded(p.lat, p.lon), k = kpNow()
    const dir = p.lat >= 0 ? 'northern' : 'southern'
    const sub = !c ? 'The aurora model is unavailable right now.'
      : alt >= -6 ? `The sun is up or setting here, so even a bright display would be washed out.`
        : c.over >= 10 ? `Odds of aurora overhead in the next hour, under a dark, clear sky.`
          : c.hz >= 10 ? `Up to ${c.hz}% a little further ${dir === 'northern' ? 'north' : 'south'}: look low toward the ${dir} horizon.`
            : need < 1 ? `You sit right under the oval's usual path. Tonight's odds hinge on darkness and clouds.`
              : `The oval sits ${dir === 'northern' ? 'north' : 'south'} of you. Kp needs to reach about ${kpNeedTxt(need)} here.`
    hi.innerHTML = `<div class="hrow"><div class="pct" data-r="pct">${c ? c.over : '—'}<small>%</small></div>
<div class="hv"><span class="vd" style="--vc:${v.vc}">${esc(v.t)}</span><div class="s">${esc(sub)}</div></div></div>
<div class="hst"><div><div class="k">Kp now</div><div class="v">${k != null ? nf1.format(k) : '—'}</div></div>
<div><div class="k">Kp needed</div><div class="v">${kpNeedTxt(need)}<small>est.</small></div></div>
<div><div class="k">Sky ${nf0.format(alt).replace('-', '−')}°</div><div class="v">${sky}</div></div></div>`
    const el = $('[data-r=pct]', hi)
    if (c && el) {
      const from = shown.pct
      shown.pct = c.over
      tween('pct', from, c.over, (x) => { if (el.isConnected) el.firstChild.nodeValue = String(Math.round(x)) })
    }
  }
  function cloudIn(start, end) {
    if (!cloud || cloud.pid !== selId) return null
    const out = []
    for (let i = 0; i < cloud.t.length; i++) if (cloud.t[i] + 3600e3 > start && cloud.t[i] < end && num(cloud.c[i]) != null) out.push({ t: cloud.t[i], c: cloud.c[i] })
    return out
  }
  function paintTonight() {
    const box = R('tonight')
    const p = selSpot()
    if (!p) { box.className = ''; box.innerHTML = ''; return }
    box.className = 'card tn'
    const tz = p.tz
    const now = Date.now()
    let w = darkWindow(p.lat, p.lon, now)
    if (w.now && !w.allDay && w.end - now < 90 * 60000) { const nx = darkWindow(p.lat, p.lon, w.end + 60000); if (!nx.none) w = nx }
    const need = kpNeeded(p.lat, p.lon)
    const title = w.none ? 'Tonight' : w.allDay ? 'Polar night' : w.now ? 'Dark now' : (tDay(w.start, tz) === tDay(now, tz) ? 'Tonight' : tDay(w.start, tz) + ' night')
    const head = `<div class="th"><h2>${title} in ${esc(p.name)}</h2><span class="mut" style="font-size:12px;font-weight:650;white-space:nowrap">local time</span></div>`
    if (w.none) {
      box.innerHTML = head + `<div class="vb"><div class="ring" style="--vc:#f2b84b">${svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', 26)}</div><div><div class="vt">Too bright</div><div class="vs mut">The sun never gets 12° below the horizon here in the next day. Auroras need a properly dark sky.</div></div></div>`
      return
    }
    if (!kpf) {
      box.innerHTML = head + (S.kpf === 'error' ? `<div class="err"><b>Forecast unavailable</b>${esc(E.kpf || '')}<br><button class="btn sec" data-act="retry">Retry</button></div>` : '<span class="sk" style="height:52px;margin:12px 0 8px"></span><span class="sk" style="height:60px"></span>')
      return
    }
    const from = Math.max(now, w.start)
    const slots = kpf.filter((r) => r.t < w.end && r.t + H3 > from)
    const peak = slots.reduce((m, r) => (!m || r.kp > m.kp ? r : m), null)
    const pk = peak ? peak.kp : (kpNow() ?? 0)
    const margin = pk - need
    const cl = cloudIn(from, w.end)
    const avgC = cl && cl.length ? cl.reduce((s, x) => s + x.c, 0) / cl.length : null
    const best = cl && cl.length ? cl.reduce((m, x) => (x.c < m.c ? x : m), cl[0]) : null
    let vt, vc, vs
    if (margin >= 2 && pk >= 3) { vt = 'Strong odds'; vc = '#18b884' } else if (margin >= 0) { vt = 'Good odds'; vc = '#2fc28f' } else if (margin >= -1.5) { vt = 'Long shot'; vc = '#e0a526' } else { vt = 'Unlikely'; vc = '#8c93b3' }
    const look = p.lat >= 0 ? 'north' : 'south'
    vs = need < 1 ? `${esc(p.name)} sits under the auroral zone, so even quiet nights (Kp ${nf1.format(pk)} at best) can glow. Get away from lights and look up.`
      : margin >= 0 ? `Kp should reach ${nf1.format(pk)}${peak ? ' around ' + tHour(peak.t, tz) : ''}, enough for ${esc(p.name)} (≈${kpNeedTxt(need)}). Find a dark spot and look ${look}.`
      : margin >= -1.5 ? `Peak Kp ${nf1.format(pk)} is a little below the ≈${kpNeedTxt(need)} needed here. Worth a glance ${look} if it spikes.`
        : `Kp ${nf1.format(pk)} at best, well below the ≈${kpNeedTxt(need)} ${esc(p.name)} needs.`
    if (avgC != null && avgC >= 85 && margin >= -1.5) {
      if (best && best.c < 50) { vs += ` Mostly cloudy, with a break near ${tHour(best.t, tz)}.` } else { vt = 'Clouded out'; vc = '#7d86a8'; vs = `The geomagnetic odds are there (Kp ${nf1.format(pk)}), but the sky looks overcast all night.` }
    }
    const span = w.allDay ? 'Dark around the clock' : `${w.now ? 'now' : tClock(w.start, tz)} – ${tClock(w.end, tz)}`
    const mins = Math.round((w.end - from) / 60000)
    const hrs = mins < 60 ? mins + ' min' : Math.round(mins / 60) + ' h'
    let cloudHtml
    if (cl && cl.length) {
      cloudHtml = `<div class="cb">${cl.map((x) => `<i class="${x.c < 40 ? 'clr' : ''}" style="height:${Math.max(7, x.c)}%" title="${esc(tHour(x.t, tz))}: ${x.c}%"></i>`).join('')}</div>
<div class="cbl mut"><span>${esc(tHour(cl[0].t, tz))}</span><span>Cloud cover by hour · green = mostly clear</span><span>${esc(tHour(cl[cl.length - 1].t, tz))}</span></div>`
    } else if (S.cloud === 'error') cloudHtml = `<div class="tl"><div><span class="ic">${svg(I.cloud, 17)}</span><span class="mut" style="flex:1">${esc(E.cloud || 'Cloud forecast unavailable.')}</span><button class="btn sec" style="margin:0;min-height:36px" data-act="cloudretry">Retry</button></div></div>`
    else cloudHtml = '<span class="sk" style="height:44px;margin:12px 0 2px"></span>'
    box.innerHTML = head + `<div class="vb"><div class="ring" style="--vc:${vc}">${svg(I.moon, 26, 2.2)}</div><div style="min-width:0"><div class="vt">${vt}</div><div class="vs mut">${vs}</div></div></div>
<div class="tl"><div><span class="ic">${svg(I.moon, 16, 2.2)}</span><span>Dark <b>${esc(span)}</b>${w.allDay ? '' : ` <span class="mut">· ${hrs}</span>`}</span></div>
<div><span class="ic">${svg(I.aur, 17, 2.1)}</span><span>Peak Kp <b>${nf1.format(pk)}</b>${peak ? ` <span class="mut">· ${esc(tHour(peak.t, tz))}–${esc(tHour(peak.t + H3, tz))}, ${esc(peak.o)}</span>` : ''}</span></div>
${avgC != null ? `<div><span class="ic">${svg(I.cloud, 17)}</span><span>Clouds <b>${nf0.format(avgC)}%</b> on average${best ? ` <span class="mut">· clearest ${esc(tHour(best.t, tz))} (${best.c}%)</span>` : ''}</span></div>` : ''}</div>${cloudHtml}`
  }
  function paintKp() {
    const box = R('kp')
    if (!kpf && !kp1) {
      box.innerHTML = `<h2>Planetary Kp</h2>` + (S.kpf === 'error' && S.kp1 !== 'loading'
        ? `<div class="err"><b>NOAA is not answering</b>${esc(E.kpf || 'Could not load the K-index.')}<br><button class="btn" data-act="retry">${svg(I.refresh, 17, 2.4)} Retry</button></div>`
        : '<span class="sk" style="height:58px;margin:10px 0"></span><span class="sk" style="height:10px"></span><div class="wnd">' + '<div><span class="sk" style="height:34px"></span></div>'.repeat(3) + '</div>')
      return
    }
    const k = kpNow() ?? 0
    const L = level(k)
    const w = wind
    const bzTxt = w?.bz == null ? '' : w.bz <= -5 ? 'south · strong push' : w.bz < -1 ? 'south · helps' : w.bz > 1 ? 'north · calm' : 'neutral'
    const spTxt = w?.speed == null ? '' : w.speed >= 600 ? 'fast stream' : w.speed >= 450 ? 'elevated' : 'normal'
    box.innerHTML = `<button class="kpc" data-act="guide" aria-label="How Kp works">
<div class="kph"><h2>Planetary Kp</h2><span class="more">How it works${svg(I.right, 15, 2.4)}</span></div>
<div class="kpb"><div class="v" data-r="kpv">${nf1.format(k)}</div><div class="l"><span class="lv" style="--lc:${L.c};--li:${ink(L.c)}">${L.g ? L.g + ' · ' : ''}${L.name}</span>
<div class="t mut">${kp1 ? `1-minute estimate · ${kpThird(k)}` : 'latest 3-hour value'}</div></div></div>
<div class="seg9">${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => `<i class="${k >= i ? 'on' : ''}" style="--c:${level(i + 0.5).c}"></i>`).join('')}</div>
<div class="seg9l mut">${[[0, '0'], [3, '3'], [5, '5 · G1'], [7, '7 · G3'], [9, '9']].map(([v, t]) => `<span style="left:${(v / 9 * 100).toFixed(2)}%">${t}</span>`).join('')}</div>
<div class="wnd"><div><div class="k mut">${svg(I.wind, 13, 2.4)}Wind</div><div class="v">${w?.speed != null ? nf0.format(w.speed) : '—'}<small>km/s</small></div><div class="n mut">${spTxt}</div></div>
<div><div class="k mut">Bz</div><div class="v">${w?.bz != null ? (w.bz > 0 ? '+' : '') + nf1.format(w.bz) : '—'}<small>nT</small></div><div class="n mut">${bzTxt}</div></div>
<div><div class="k mut">Bt</div><div class="v">${w?.bt != null ? nf1.format(w.bt) : '—'}<small>nT</small></div><div class="n mut">${w?.bt == null ? (S.wind === 'error' ? 'unavailable' : '') : w.bt >= 15 ? 'very strong' : w.bt >= 8 ? 'strong field' : 'typical'}</div></div></div></button>`
    const el = $('[data-r=kpv]', box)
    const from = shown.kp; shown.kp = k
    tween('kp', from, k, (x) => { if (el.isConnected) el.textContent = nf1.format(x) })
  }
  function bars() {
    if (!kpf) return []
    const now = Date.now()
    return kpf.filter((r) => r.t + H3 > now - 24 * 3600e3)
  }
  function paintForecast() {
    const box = R('fc')
    const p = selSpot(), tz = p?.tz
    if (!kpf) {
      box.innerHTML = `<h2>Next 3 days</h2>` + (S.kpf === 'error' ? `<div class="err">Forecast unavailable.<br><button class="btn sec" data-act="retry">Retry</button></div>` : '<span class="sk" style="height:150px;margin-top:10px"></span>')
      return
    }
    box.innerHTML = `<div class="fch"><div style="min-width:0"><h2>Kp forecast</h2><div class="mut" style="font-size:12.5px;font-weight:600;margin-top:2px;white-space:nowrap">Past day + next 3</div></div><div class="rd mut" data-r="rd"></div></div>
<div class="plot" data-r="plot"></div>
<div class="lg mut"><span><i style="background:var(--acc)"></i>Observed</span><span><i style="background:var(--acc);opacity:.45"></i>Predicted</span>${p ? `<span><i style="background:color-mix(in srgb,var(--vio) 22%,transparent)"></i>Dark hours</span>${kpNeeded(p.lat, p.lon) >= 0.5 ? '<span><i style="height:0;border-top:2px dashed #e0a526;border-radius:0"></i>Needed here</span>' : ''}` : ''}</div>
<div class="dh mut">NOAA daily outlook · UTC days</div><div class="days">${dayPills()}</div>`
    paintChart()
  }
  function dayPills() {
    const days = []
    const now = Date.now()
    for (let i = 0; i < 3; i++) {
      const d0 = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + i)
      const key = new Date(d0).toISOString().slice(0, 10)
      const ks = kpf.filter((r) => r.t >= d0 && r.t < d0 + 86400e3)
      const mx = ks.length ? Math.max(...ks.map((r) => r.kp)) : null
      const sc = scales?.find((s) => s.date === key)
      const gS = sc ? sc.g : mx != null ? Math.max(0, Math.floor(mx + 0.17) - 4) : null
      days.push(`<div class="in" style="animation-delay:${i * 60}ms"><div class="d mut">${fmt('UTC', { weekday: 'short' }).format(d0)}</div><div class="v">${mx != null ? nf1.format(mx) : '—'}<small>max Kp</small></div>
<span class="g" style="--c:${gS ? level(gS + 4).c : '#8c93b3'};--ci:${gS ? ink(level(gS + 4).c) : '#fff'}">${gS != null ? G_TXT[clamp(gS, 0, 5)] : '—'}</span></div>`)
    }
    return days.join('')
  }
  function paintChart() {
    const plot = R('plot'); if (!plot) return
    const bs = bars(); if (!bs.length) { plot.innerHTML = '<div class="err">No forecast values.</div>'; return }
    const p = selSpot(), tz = p?.tz
    const W = Math.max(240, Math.round(plot.clientWidth || 326)), H = 150
    const padL = 16, padT = 16, padB = 18
    const ymax = Math.max(6, Math.ceil(Math.max(...bs.map((b) => b.kp)) + 0.5), p ? Math.ceil(Math.min(9, kpNeeded(p.lat, p.lon)) + 0.5) : 0)
    const n = bs.length, bw = (W - padL) / n
    const y = (v) => padT + (1 - v / ymax) * (H - padT - padB)
    const now = Date.now()
    let h = ''
    // dark-hour shading for the spot
    if (p) {
      let s0 = -1
      for (let i = 0; i <= n; i++) {
        const dk = i < n && sunAlt(p.lat, p.lon, bs[i].t + H3 / 2) < DARK_ALT
        if (dk && s0 < 0) s0 = i
        if (!dk && s0 >= 0) { h += `<rect x="${(padL + s0 * bw).toFixed(1)}" y="${padT - 6}" width="${((i - s0) * bw).toFixed(1)}" height="${H - padT - padB + 6}" fill="var(--vio)" opacity=".14" rx="4"/>`; s0 = -1 }
      }
    }
    for (const gl of [3, 5, 7, 9].filter((v) => v <= ymax)) {
      h += `<line x1="${padL}" x2="${W}" y1="${y(gl).toFixed(1)}" y2="${y(gl).toFixed(1)}" stroke="currentColor" stroke-opacity=".1"/><text x="0" y="${(y(gl) + 3.5).toFixed(1)}" font-size="10" font-weight="700" fill="currentColor" fill-opacity=".45">${gl}</text>`
    }
    // day separators + labels
    let prev = ''
    const dl = []
    for (let i = 0; i < n; i++) {
      const k = dayKey(bs[i].t, tz)
      if (k !== prev) {
        const x = padL + i * bw
        if (prev) h += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${padT - 8}" y2="${H - padB}" stroke="currentColor" stroke-opacity=".16"/>`
        if (dl.length && x - dl[dl.length - 1].x < 46) dl.pop()
        if (x < W - 30) dl.push({ x, t: dayKey(now, tz) === k ? 'TODAY' : tDay(bs[i].t, tz).toUpperCase() })
        prev = k
      }
    }
    for (const d of dl) h += `<text x="${(d.x + 3).toFixed(1)}" y="${padT - 6}" font-size="10" font-weight="800" fill="currentColor" fill-opacity=".55">${esc(d.t)}</text>`
    let cur = -1
    for (let i = 0; i < n; i++) {
      const b = bs[i], x = padL + i * bw + 1, yy = y(b.kp), c = level(b.kp).c
      const pred = b.o === 'predicted', est = b.o === 'estimated'
      if (b.t <= now && b.t + H3 > now) cur = i
      const on = i === (selBar >= 0 ? selBar : cur)
      h += `<rect x="${x.toFixed(1)}" y="${yy.toFixed(1)}" width="${Math.max(1, bw - 2).toFixed(1)}" height="${Math.max(1.5, H - padB - yy).toFixed(1)}" rx="${Math.min(3, bw / 3).toFixed(1)}" fill="${c}" opacity="${on ? 1 : pred ? 0.42 : est ? 0.7 : 0.92}"${on ? ' stroke="currentColor" stroke-opacity=".55" stroke-width="1.2"' : ''}/>`
    }
    if (cur >= 0) {
      const x = padL + cur * bw + ((now - bs[cur].t) / H3) * bw
      h += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${padT - 2}" y2="${H - padB}" stroke="currentColor" stroke-width="1.5" stroke-opacity=".7"/><text x="${x.toFixed(1)}" y="${H - 4}" font-size="10" font-weight="800" text-anchor="middle" fill="currentColor">NOW</text>`
    }
    if (p && kpNeeded(p.lat, p.lon) >= 0.5) {
      const nd = Math.min(9, kpNeeded(p.lat, p.lon)), yy = y(nd)
      h += `<line x1="${padL}" x2="${W}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}" stroke="#e0a526" stroke-width="1.6" stroke-dasharray="4 3"/>`
    }
    // hour ticks every 6 h (spot time)
    const nowX = cur >= 0 ? padL + cur * bw + ((now - bs[cur].t) / H3) * bw : -99
    for (let i = 2; i < n; i += 4) {
      const tx = padL + i * bw
      if (Math.abs(tx - nowX) < 34 || tx > W - 14) continue
      const hr = tHour(bs[i].t, tz)
      h += `<text x="${tx.toFixed(1)}" y="${H - 4}" font-size="9.5" font-weight="650" text-anchor="middle" fill="currentColor" fill-opacity=".4">${esc(hr.replace(' ', ''))}</text>`
    }
    plot.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-label="Kp forecast chart">${h}</svg>`
    paintReadout(cur)
  }
  function paintReadout(cur) {
    const rd = R('rd'); if (!rd) return
    const bs = bars(); const i = selBar >= 0 ? selBar : cur
    const b = bs[i]; if (!b) { rd.innerHTML = ''; return }
    const tz = selSpot()?.tz
    const L = level(b.kp)
    rd.innerHTML = `<b>Kp ${nf1.format(b.kp)}</b> <span style="color:color-mix(in srgb,${L.c} 62%,var(--tx));font-weight:800">${L.g || L.name}</span><br>${esc(tDay(b.t, tz))} ${esc(tHour(b.t, tz))}–${esc(tHour(b.t + H3, tz))} · ${esc(b.o)}`
  }
  function pickBar(e) {
    const plot = R('plot'); if (!plot) return
    const r = plot.getBoundingClientRect(); const bs = bars(); if (!bs.length) return
    const i = clamp(Math.floor((e.clientX - r.left - 16) / ((r.width - 16) / bs.length)), 0, bs.length - 1)
    if (i !== selBar) { selBar = i; paintChart() }
  }

  // ── Sheets ────────────────────────────────────────────────────────────────
  let layer = null, sheetKind = ''
  function openSheet(kind, title, bodyHtml, onMount) {
    closeSheet(true)
    sheetKind = kind
    layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim" data-close></div><div class="sheet" role="dialog" aria-label="${esc(title)}"><div class="grab"><span></span></div>
<div class="shh"><h3>${esc(title)}</h3><button class="ib" data-close aria-label="Close">${svg(I.x, 20)}</button></div><div class="shb">${bodyHtml}</div></div>`
    app.appendChild(layer)
    const sheet = layer.querySelector('.sheet')
    layer.getBoundingClientRect()
    layer.classList.add('open')
    let sy = null, dy = 0
    const down = (e) => { if (e.target.closest('button')) return; sy = e.clientY; dy = 0; sheet.classList.add('drag'); e.currentTarget.setPointerCapture?.(e.pointerId) }
    const move = (e) => { if (sy == null) return; dy = Math.max(0, e.clientY - sy); sheet.style.transform = `translateY(${dy}px)` }
    const up = () => { if (sy == null) return; sy = null; sheet.classList.remove('drag'); sheet.style.transform = ''; if (dy > 90) closeSheet() }
    for (const hd of layer.querySelectorAll('.grab,.shh')) { hd.addEventListener('pointerdown', down); hd.addEventListener('pointermove', move); hd.addEventListener('pointerup', up); hd.addEventListener('pointercancel', up) }
    onMount?.(layer)
  }
  function closeSheet(now) {
    if (!layer) return
    const l = layer; layer = null; sheetKind = ''
    if (now || reduced) { l.remove(); return }
    l.classList.remove('open')
    later(() => l.remove(), 340)
  }
  let geoSeq = 0, geoT = 0, geoQ = '', geoRes = null, geoErr = ''
  const needShort = (k) => k < 1 ? 'under the oval' : 'needs Kp ' + kpNeedTxt(k)
  function spotRow(p) {
    const c = chanceAt(p.lat, p.lon)
    return `<div class="pr${p.id === selId ? ' sel' : ''}"><button class="pk" data-pick="${esc(p.id)}"><span class="pl"><div class="pc">${esc(p.name)}${p.example ? '<span class="exb">Example</span>' : ''}</div><div class="pn mut">${esc([p.admin && p.admin !== p.name ? p.admin : '', p.country].filter(Boolean).join(', '))}</div></span>
<span class="av"><b>${c ? c.over + '%' : '—'}</b><small class="mut">${needShort(kpNeeded(p.lat, p.lon))}</small></span></button><button class="rm" data-rm="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${svg(I.x, 18, 2.4)}</button></div>`
  }
  function spotsBody() {
    if (geoQ.trim().length >= 2) {
      if (geoErr) return `<div class="none mut">${esc(geoErr)}<br><button class="btn sec" data-act="georetry">Retry</button></div>`
      if (!geoRes) return `<div style="padding:6px 0">${'<span class="sk" style="height:52px;margin:6px 0"></span>'.repeat(3)}</div>`
      if (!geoRes.length) return `<div class="none mut">No place called “${esc(geoQ.trim())}”. Try another spelling.</div>`
      return `<div class="grp mut">Results</div>` + geoRes.map((r, i) => `<div class="pr"><button class="pk" data-geo="${i}"><span class="gl">${svg(I.pin, 18, 2.2)}</span><span class="pl"><div class="pc">${esc(r.name)}</div><div class="pn mut">${esc([r.admin1, r.country].filter(Boolean).join(', '))}</div></span>
<span class="av"><small class="mut">${needShort(kpNeeded(r.latitude, r.longitude))}</small></span></button></div>`).join('')
    }
    const exN = spots.filter((p) => p.example).length
    return `<div class="grp mut"><span>Your spots · ${spots.length}</span>${exN ? '<button data-act="rmex">Remove examples</button>' : ''}</div>` +
      (spots.length ? spots.map(spotRow).join('') : `<div class="none mut">No spots yet. Search for a town, a cabin area or a dark-sky park.<div class="tries" style="margin-top:12px">${EXAMPLES.map((e) => `<button class="btn sec" style="margin:0" data-try="${e.id}">${esc(e.name)}</button>`).join('')}</div></div>`)
  }
  function paintSpotList() {
    if (sheetKind !== 'spots' || !layer) return
    const box = layer.querySelector('[data-r=plist]')
    if (box) box.innerHTML = spotsBody()
  }
  function openSpots(focus) {
    geoQ = ''; geoRes = null; geoErr = ''
    openSheet('spots', 'Spots', `<label class="srch">${svg(I.search, 18, 2.2)}<input type="search" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder="Search a place" aria-label="Search a place"></label><div data-r="plist">${spotsBody()}</div>`, (l) => {
      const inp = l.querySelector('input')
      inp.addEventListener('input', () => { geoQ = inp.value; geoRes = null; geoErr = ''; paintSpotList(); if (geoT) { clearTimeout(geoT); timers.delete(geoT) } if (geoQ.trim().length >= 2) geoT = later(runGeo, 320) })
      if (focus) later(() => { try { inp.focus() } catch {} }, 360)
    })
  }
  async function runGeo() {
    const q = geoQ.trim(); const seq = ++geoSeq
    try {
      const d = await http(`${GEO}?name=${encodeURIComponent(q)}&count=8&language=en&format=json`, 86400)
      if (seq !== geoSeq) return
      geoRes = Array.isArray(d?.results) ? d.results.filter((r) => num(r.latitude) != null) : []
    } catch (e) { if (seq !== geoSeq) return; geoErr = e?.message || 'Search failed.' }
    paintSpotList()
  }
  function openGuide() {
    const p = selSpot()
    const ml = p ? Math.abs(magLat(p.lat, p.lon)) : null
    const here = p ? Math.round(clamp(kpNeeded(p.lat, p.lon), 0, 9)) : -1
    const rowsH = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => {
      const L = level(k)
      return `<div class="${k === here ? 'here' : ''}"><span class="kb" style="--c:${L.c};--ci:${ink(L.c)}">${k}</span><span class="nm">${L.g ? L.g + ' · ' : ''}${L.name}${k === here && p ? ` · <b>${esc(p.name)}</b>` : ''}</span><span class="la mut">${nf0.format(66.5 - 2 * k)}° mag.</span></div>`
    }).join('')
    openSheet('guide', 'How Kp works', `<p class="pab">Kp is a 0–9 index of how disturbed Earth's magnetic field is, updated every 3 hours by NOAA. The higher it goes, the further the auroral oval spreads toward the equator. Each step pushes it about 2° of magnetic latitude.</p>
${p ? `<p class="pab"><b>${esc(p.name)}</b> sits at about ${nf0.format(ml)}° magnetic latitude, ${kpNeeded(p.lat, p.lon) < 1 ? 'right under the auroral zone: displays are possible even at Kp 0–1 on a dark, clear night.' : `so it needs roughly Kp ${kpNeedTxt(kpNeeded(p.lat, p.lon))} for aurora on the horizon.`}</p>` : ''}
<div class="lad">${rowsH}</div>
<p class="pab mut">Southward Bz (negative) lets the solar wind couple into the magnetic field, and fast wind brings more energy: watch both when a storm is forecast. The latitudes here are a rule of thumb for horizon viewing; the map and the % come straight from NOAA's OVATION model.</p>`)
  }

  // ── Events ────────────────────────────────────────────────────────────────
  let refreshing = false
  async function refresh() {
    if (refreshing) return
    refreshing = true
    const b = $('[data-act=refresh]'); b.classList.add('spin')
    await Promise.all([loadGlobal(true), selSpot() ? loadCloud() : null])
    refreshing = false
    if (alive) b.classList.remove('spin')
  }
  app.addEventListener('click', (e) => {
    const t = e.target.closest('button,[data-close]')
    if (!t) return
    if (t.hasAttribute('data-close')) { closeSheet(); return }
    const act = t.dataset.act
    if (t.dataset.pick) { selectSpot(t.dataset.pick); if (sheetKind === 'spots') closeSheet(); return }
    if (t.dataset.try) { const ex = EXAMPLES.find((x) => x.id === t.dataset.try); if (ex) addSpot({ id: ex.id, name: ex.name, admin1: ex.admin, country: ex.country, latitude: ex.lat, longitude: ex.lon, timezone: ex.tz }); return }
    if (t.dataset.rm) { removeSpot(t.dataset.rm); return }
    if (t.dataset.geo) { const r = geoRes?.[+t.dataset.geo]; if (r) addSpot(r); return }
    if (act === 'spots') openSpots(false)
    else if (act === 'add') openSpots(true)
    else if (act === 'refresh') refresh()
    else if (act === 'retry') loadGlobal(true)
    else if (act === 'cloudretry') loadCloud()
    else if (act === 'rmex') removeExamples()
    else if (act === 'guide') openGuide()
    else if (act === 'storeretry') retryStore()
    else if (act === 'georetry') { geoErr = ''; geoRes = null; paintSpotList(); runGeo() }
  })
  mapW.addEventListener('click', (e) => { if (e.target.closest('button')) return; shimmer(5000) })
  let scrubbing = false
  app.addEventListener('pointerdown', (e) => { if (e.target.closest('[data-r=plot]')) { scrubbing = true; pickBar(e) } })
  app.addEventListener('pointermove', (e) => { if (scrubbing) pickBar(e) })
  const endScrub = () => { scrubbing = false }
  app.addEventListener('pointerup', endScrub); app.addEventListener('pointercancel', endScrub)
  let ro = null
  try {
    let rT = 0, lastW = 0
    ro = new ResizeObserver(() => {
      if (rT) return
      rT = later(() => { rT = 0; const w = Math.round(mapW.clientWidth); if (w && w !== lastW) { lastW = w; sizeMap(); buildBase(); buildAurora(); drawMap(0) } paintChart() }, 120)
    })
    ro.observe(app)
  } catch {}

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  let poll = 0, tick = 0
  const startPoll = () => {
    if (!poll) poll = setInterval(() => { if (!ctx.paused && Date.now() - lastGlobal > 4.5 * 60000) loadGlobal(false) }, 60000)
    if (!tick) tick = setInterval(() => { if (!ctx.paused) { paintHeader(); paintChart() } }, 60000)
  }
  const stopPoll = () => { if (poll) clearInterval(poll); if (tick) clearInterval(tick); poll = 0; tick = 0 }
  const offTheme = ctx.onThemeChange?.(() => { applyTheme(); paintChart(); drawMap(0) })
  const offPause = ctx.onPause?.(() => { stopPoll(); flushTweens(); shimmerUntil = 0; if (raf) cancelAnimationFrame(raf); raf = 0; drawMap(0) })
  const offResume = ctx.onResume?.(() => { startPoll(); if (Date.now() - lastGlobal > 5 * 60000) loadGlobal(false); else shimmer(2500) })
  ctx.onCleanup(() => {
    alive = false
    stopPoll(); clearTimers(); tweens.clear()
    if (raf) cancelAnimationFrame(raf); raf = 0
    try { ro?.disconnect() } catch {}
    try { offTheme?.(); offPause?.(); offResume?.() } catch {}
    root.innerHTML = ''
  })

  // ── Boot ──────────────────────────────────────────────────────────────────
  sizeMap(); buildBase(); drawMap(0)
  paintAll()
  await loadStore()
  if (!alive) return
  sizeMap(); buildBase(); drawMap(0)
  paintAll()
  loadLand()
  await Promise.all([loadGlobal(false), selSpot() ? loadCloud() : null])
  if (!alive) return
  if (!ctx.paused) startPoll()
}
