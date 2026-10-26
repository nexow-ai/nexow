// nexow:mobile-ready
// ISS Tracker — where the International Space Station is right now, on a theme-aware world
// map with the day/night terminator, its visibility footprint and one orbit of ground track,
// plus the next passes over your city (rise / peak / set, and whether you can actually see it).
// Data (all keyless, through ctx.data.http):
//   live fix      https://api.wheretheiss.at/v1/satellites/25544        (polled every 5 s)
//   orbit (TLE)   https://api.wheretheiss.at/v1/satellites/25544/tles   (propagated with SGP4,
//                 satellite.js from esm.sh, for the ground track and pass predictions)
//   place below   https://api.wheretheiss.at/v1/coordinates/<lat>,<lon> (country / time zone)
//   land outline  world-atlas land-110m (Natural Earth) from jsDelivr
//   city search   Open-Meteo geocoding API
// Storage: one ctx.store key per saved city (`place:<id>` → { id, name, admin, country, cc,
// lat, lon, tz, at }). UI prefs and the last fix + TLE (stale-while-revalidate) in ctx.state.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'iss'
  root.innerHTML = ''

  // ── Constants & helpers ───────────────────────────────────────────────────
  const LOC = 'en-US'
  const SAT = 'https://api.wheretheiss.at/v1/satellites/25544'
  const COORD = 'https://api.wheretheiss.at/v1/coordinates/'
  const LAND = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-110m.json'
  const GEO = 'https://geocoding-api.open-meteo.com/v1/search'
  const SATJS = 'https://esm.sh/satellite.js@5'
  const RE = 6371
  const POLL = 5000
  const MIN_EL = 10
  const HOURS = 72
  const MAX_PLACES = 10
  const D2R = Math.PI / 180, R2D = 180 / Math.PI
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const wrap = (l) => ((((l + 180) % 360) + 360) % 360) - 180
  const num = (v) => { const n = typeof v === 'string' ? parseFloat(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null }
  const nf0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const nf2 = new Intl.NumberFormat(LOC, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  let regionNames = null
  try { regionNames = new Intl.DisplayNames([LOC], { type: 'region' }) } catch {}
  const countryName = (cc) => { try { return regionNames?.of(cc) || cc } catch { return cc } }
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    station: '<rect x="2" y="8" width="5.5" height="8" rx=".8" fill="currentColor" stroke="none"/><rect x="16.5" y="8" width="5.5" height="8" rx=".8" fill="currentColor" stroke="none"/><path d="M7.5 12h9"/><rect x="10" y="9.5" width="4" height="5" rx="1.2"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
    shade: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    orbit: '<ellipse cx="12" cy="12" rx="9.5" ry="4.5" transform="rotate(-25 12 12)"/><circle cx="12" cy="12" r="2.6"/>',
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    ring: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>'
  }
  const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
  const DIRW = { N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest' }
  const dir = (az) => DIRS[Math.round((((az % 360) + 360) % 360) / 45) % 8]

  // Example + one-tap picks: coordinates and zones as the Open-Meteo geocoder returns them.
  const EXAMPLE = { id: 'example', name: 'New York', admin: 'New York', country: 'United States', cc: 'US', lat: 40.71427, lon: -74.00597, tz: 'America/New_York', example: true }
  const PICKS = [
    { id: '5128581', name: 'New York', admin: 'New York', country: 'United States', cc: 'US', lat: 40.71427, lon: -74.00597, tz: 'America/New_York' },
    { id: '2643743', name: 'London', admin: 'England', country: 'United Kingdom', cc: 'GB', lat: 51.50853, lon: -0.12574, tz: 'Europe/London' },
    { id: '2988507', name: 'Paris', admin: 'Île-de-France', country: 'France', cc: 'FR', lat: 48.85341, lon: 2.3488, tz: 'Europe/Paris' },
    { id: '5368361', name: 'Los Angeles', admin: 'California', country: 'United States', cc: 'US', lat: 34.05223, lon: -118.24368, tz: 'America/Los_Angeles' },
    { id: '1850147', name: 'Tokyo', admin: 'Tokyo', country: 'Japan', cc: 'JP', lat: 35.6895, lon: 139.69171, tz: 'Asia/Tokyo' },
    { id: '2147714', name: 'Sydney', admin: 'New South Wales', country: 'Australia', cc: 'AU', lat: -33.86785, lon: 151.20732, tz: 'Australia/Sydney' }
  ]

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  let units = st.units === 'mi' ? 'mi' : 'km'
  let view = st.view === 'world' ? 'world' : 'follow'
  let pf = st.pf === 'vis' ? 'vis' : 'all'
  let selId = typeof st.sel === 'string' ? st.sel : null
  let showExample = st.example !== false
  const validPos = (p) => p && num(p.lat) != null && num(p.lon) != null && num(p.ts) != null
  let pos = validPos(st.last) ? st.last : null // { lat, lon, alt, vel, vis, foot, ts }
  let liveOk = false
  let posErr = ''
  let fails = 0
  let tle = st.tle && st.tle.l1 && st.tle.l2 ? st.tle : null
  let S = null, satrec = null
  let orbitState = 'loading', orbitErr = ''
  let landPath = null, landState = 'loading'
  let over = null, overAt = 0
  let places = []
  let storeErr = ''
  let storeReady = false
  let passes = null, passState = 'idle', passKey = '', passFor = null
  let alive = true
  let lastSave = 0
  const shown = { alt: null, vel: null, lat: null, lon: null }
  const savePrefs = () => { try { ctx.setState({ units, view, pf, sel: selId, example: showExample, last: pos, tle }) } catch {} }

  // ── Timers + the single rAF loop (number tweens only; idle otherwise) ─────
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const clearTimers = () => { for (const t of timers) clearTimeout(t); timers.clear() }
  let pollT = 0, tickI = 0
  const tweens = new Map()
  let raf = 0
  function loop(now) {
    raf = 0
    if (!alive || ctx.paused) { flushTweens(); return }
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    if (tweens.size) raf = requestAnimationFrame(loop)
  }
  const kick = () => { if (!raf && alive && !ctx.paused) raf = requestAnimationFrame(loop) }
  function tween(key, from, to, apply, dur = 800) {
    if (reduced || ctx.paused || from == null || !Number.isFinite(from) || Math.abs(from - to) < 1e-9) { tweens.delete(key); apply(to); return }
    tweens.set(key, { from, to, apply, dur, start: 0 }); kick()
  }
  function flushTweens() { for (const t of tweens.values()) t.apply(t.to); tweens.clear() }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.iss{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.iss>#iss-app{overflow:hidden!important;overflow:clip!important;min-height:0}
#root.iss *{max-width:none!important;overflow-wrap:normal}
#root.iss svg,#root.iss canvas{max-height:none!important}
#root.iss [role=dialog]{max-width:none!important;max-height:none!important;overflow:hidden}
#root.iss button{min-width:0;min-height:0;overflow-wrap:normal;font-size:inherit}
#iss-app{--acc:#f29d0b;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#iss-app.light{--page:color-mix(in srgb,var(--tbg) 92%,#e6ddcf);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(30,40,70,.06),0 10px 28px -12px rgba(30,40,70,.22);--accTx:#b06a00;--soft:color-mix(in srgb,var(--tx) 5%,transparent);--hair:color-mix(in srgb,var(--tx) 9%,transparent);--glass:rgba(255,255,255,.78)}
#iss-app.dark{--acc:#ffb020;--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 90%,#8aa4d6);--line:rgba(255,255,255,.08);--shadow:none;--accTx:#ffc34d;--soft:rgba(255,255,255,.07);--hair:rgba(255,255,255,.09);--glass:rgba(10,18,32,.72)}
#iss-app [hidden]{display:none!important}
#iss-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#iss-app button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#iss-app button:active{transform:scale(.96)}
#iss-app .top{display:flex;align-items:center;gap:10px;padding:12px 16px 8px;flex:0 0 auto}
#iss-app .logo{width:40px;height:40px;flex:0 0 40px;border-radius:13px;display:grid;place-items:center;color:#1b1203;background:linear-gradient(140deg,#ffc94d,var(--acc));box-shadow:0 6px 16px -6px color-mix(in srgb,var(--acc) 80%,transparent)}
#iss-app .ttl{flex:1;min-width:0}
#iss-app h1{margin:0;font-size:22px;font-weight:800;letter-spacing:-.025em;line-height:1.1;white-space:nowrap}
#iss-app .live{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:650;margin-top:2px;white-space:nowrap;min-width:0}
#iss-app .live span+span{min-width:0;overflow:hidden;text-overflow:ellipsis}
#iss-app .dot{position:relative;width:7px;height:7px;border-radius:50%;flex:0 0 7px;background:color-mix(in srgb,var(--tx) 30%,transparent)}
#iss-app .dot.on{background:#22c55e}
#iss-app .dot.on::after{content:'';position:absolute;inset:0;border-radius:50%;background:#22c55e;animation:iss-beat 2s ease-out infinite}
#iss-app .dot.off{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.22)}
#iss-app .seg{display:flex;gap:2px;padding:3px;border-radius:12px;background:var(--soft);flex:0 0 auto}
#root.iss #iss-app .seg button{min-height:32px;padding:0 10px;border-radius:9px;font-size:13px;font-weight:750;white-space:nowrap;opacity:.6}
#iss-app .seg button.on{opacity:1;background:var(--card);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.14)}
#iss-app.dark .seg button.on{background:rgba(255,255,255,.14)}
#iss-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 16px max(24px,env(safe-area-inset-bottom))}
#iss-app .card{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);margin-bottom:12px}
/* map */
#iss-app .mapc{position:relative;overflow:hidden;border-radius:24px;margin-bottom:12px;box-shadow:var(--shadow);border:1px solid var(--line);background:var(--ocean);touch-action:pan-y;isolation:isolate}
#iss-app.light .mapc{--ocean:#d3e3f2}
#iss-app.dark .mapc{--ocean:#0a1626}
#root.iss #iss-app .mapc canvas{display:block;width:100%}
#iss-app .mk{position:absolute;left:0;top:0;width:0;height:0;z-index:2;pointer-events:none;transition:transform .9s cubic-bezier(.3,.8,.3,1)}
#iss-app .mk.jump{transition:none}
#iss-app .mk .pg{position:absolute;left:-22px;top:-22px;width:44px;height:44px;border-radius:50%;border:2px solid var(--acc);opacity:0;animation:iss-ping 2.4s ease-out infinite}
#iss-app .mk .pg.b{animation-delay:1.2s}
#iss-app .mk .core{position:absolute;left:-15px;top:-15px;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;color:#1b1203;background:radial-gradient(circle at 35% 30%,#ffe29a,var(--acc));box-shadow:0 0 0 3px color-mix(in srgb,var(--acc) 30%,transparent),0 6px 18px -4px rgba(0,0,0,.45)}
#iss-app .mk .core svg{transition:transform .9s}
#iss-app .mk.stale .core{filter:grayscale(.7);opacity:.75}
#iss-app .mk.stale .pg{display:none}
#iss-app .mov{position:absolute;z-index:3;display:flex;align-items:center;gap:6px;min-height:30px;padding:0 11px;border-radius:999px;background:var(--glass);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);font-size:12.5px;font-weight:750;white-space:nowrap;box-shadow:0 2px 10px -4px rgba(0,0,0,.25)}
#iss-app .mov.tl{left:10px;top:10px;max-width:calc(100% - 150px)!important;overflow:hidden;text-overflow:ellipsis}
#iss-app .mov.tl span{overflow:hidden;text-overflow:ellipsis}
#iss-app .mov.tl svg{flex:0 0 auto;color:var(--accTx)}
#iss-app .mapc .vseg{position:absolute;right:8px;top:8px;z-index:3;background:var(--glass);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}
#iss-app .mapc .vseg button.on{background:var(--card)}
#iss-app .mov.bl{left:10px;bottom:9px;min-height:24px;padding:0 9px;font-size:11px;font-weight:700;gap:10px}
#iss-app .mov.bl span{display:inline-flex;align-items:center;gap:4px}
#iss-app .mov.bl i.n{display:inline-block;width:10px;height:10px;border-radius:3px;background:rgba(14,26,70,.45)}
#iss-app.dark .mov.bl i.n{background:#01040b;box-shadow:inset 0 0 0 1px rgba(255,255,255,.3)}
#iss-app .mapc.w .mov.bl{display:none}
#iss-app .mapc.w .mov.tl{top:auto;bottom:9px;min-height:26px;font-size:12px}
#iss-app .mst{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;padding:20px;background:color-mix(in srgb,var(--ocean) 82%,transparent);font-size:14px;font-weight:650}
#iss-app .mst[hidden]{display:none}
#iss-app .mst .sp{width:30px;height:30px;border-radius:50%;border:3px solid color-mix(in srgb,var(--acc) 25%,transparent);border-top-color:var(--acc);animation:iss-spin .9s linear infinite}
#iss-app .mst p{margin:0;max-width:24em;line-height:1.4}
/* telemetry */
#iss-app .tele{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:var(--hair);overflow:hidden;padding:0}
#iss-app .tele>div{background:var(--card);padding:12px 14px 12px;min-width:0}
#iss-app .k{font-size:11px;font-weight:750;letter-spacing:.06em;text-transform:uppercase}
#iss-app .tele .v{font-size:25px;font-weight:800;letter-spacing:-.03em;margin-top:3px;white-space:nowrap;line-height:1.1}
#iss-app .tele .v small{font-size:13px;font-weight:700;letter-spacing:0;margin-left:3px;opacity:.5}
#iss-app .facts{display:flex;gap:8px;overflow-x:auto;scrollbar-width:none;margin:-6px -16px -6px;padding:6px 16px 18px;touch-action:pan-x pan-y}
#iss-app .facts::-webkit-scrollbar{display:none}
#iss-app .fact{flex:0 0 auto;display:flex;align-items:center;gap:9px;padding:9px 13px 9px 10px;border-radius:16px;background:var(--card);box-shadow:var(--shadow);border:1px solid var(--line);white-space:nowrap}
#iss-app .fact .fi{width:30px;height:30px;border-radius:10px;display:grid;place-items:center;background:var(--soft);color:var(--accTx);flex:0 0 30px}
#iss-app .fact.lit .fi{background:color-mix(in srgb,var(--acc) 18%,transparent)}
#iss-app .fact.dk .fi{background:rgba(70,90,160,.18);color:#6d82c9}
#iss-app .fact b{display:block;font-size:14px;font-weight:800}
#iss-app .fact span{display:block;font-size:11.5px;font-weight:600;margin-top:1px}
/* next pass */
#iss-app .sh{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:18px 4px 8px}
#iss-app h2{margin:0;font-size:17px;font-weight:800;letter-spacing:-.015em}
#root.iss #iss-app .city{display:inline-flex;align-items:center;gap:5px;min-height:36px;padding:0 10px 0 9px;border-radius:12px;font-size:14px;font-weight:750;color:var(--accTx);background:color-mix(in srgb,var(--acc) 12%,transparent);white-space:nowrap;max-width:62%!important;overflow:hidden}
#iss-app .city span{overflow:hidden;text-overflow:ellipsis}
#iss-app .city svg{flex:0 0 auto}
#iss-app .ex{display:flex;align-items:center;gap:10px;padding:9px 8px 9px 14px;border-radius:16px;margin-bottom:10px;background:color-mix(in srgb,var(--acc) 11%,transparent);font-size:13px;font-weight:600;line-height:1.35}
#iss-app .ex span{flex:1;min-width:0}
#iss-app .ex b{font-weight:800;color:var(--accTx)}
#root.iss #iss-app .ex button{min-height:36px;padding:0 11px;border-radius:11px;font-size:13px;font-weight:750;white-space:nowrap;color:var(--accTx);background:color-mix(in srgb,var(--acc) 15%,transparent)}
#iss-app .warn{display:flex;align-items:center;gap:10px;padding:9px 8px 9px 14px;border-radius:16px;margin-bottom:12px;background:rgba(245,158,11,.14);color:color-mix(in srgb,#b45309 70%,var(--tx));font-size:13px;font-weight:600}
#iss-app.dark .warn{color:#fcd34d}
#iss-app .warn span{flex:1;min-width:0}
#root.iss #iss-app .warn button{min-height:36px;padding:0 12px;border-radius:11px;font-size:13px;font-weight:750;background:rgba(245,158,11,.2);white-space:nowrap}
#root.iss #iss-app .hero{display:flex;width:100%;text-align:left;align-items:center;gap:12px;padding:16px 14px 16px 18px;position:relative;overflow:hidden;font-size:14px}
#iss-app .hero .hl{flex:1;min-width:0}
#iss-app .hero .when{font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--accTx)}
#iss-app .hero .cd{font-size:38px;font-weight:800;letter-spacing:-.045em;line-height:1.02;margin:4px 0 6px;white-space:nowrap;font-family:"SF Pro Rounded",-apple-system,BlinkMacSystemFont,system-ui,sans-serif}
#iss-app .hero .cd small{font-size:20px;letter-spacing:-.02em;opacity:.55;margin:0 2px 0 1px}
#iss-app .hero .det{font-size:13.5px;font-weight:650;line-height:1.4}
#iss-app .hero .det b{font-weight:800}
#iss-app .badge{display:inline-flex;align-items:center;gap:5px;margin-top:9px;font-size:12px;font-weight:800;padding:4px 10px 4px 8px;border-radius:999px;white-space:nowrap}
#iss-app .badge.vis{color:#1b1203;background:var(--acc)}
#iss-app .badge.day,#iss-app .badge.shadow{background:var(--soft);color:color-mix(in srgb,var(--tx) 65%,transparent)}
#iss-app .badge.now{color:#fff;background:#16a34a}
#iss-app .hero .dome{flex:0 0 112px;width:112px;height:112px}
#iss-app .plist{padding:4px 0}
#root.iss #iss-app .pr{display:flex;width:100%;align-items:center;gap:12px;min-height:62px;padding:8px 14px 8px 16px;text-align:left;font-size:14px;border-radius:0}
#iss-app .pr+.pr{border-top:1px solid var(--hair)}
#iss-app .pr:active{transform:none;background:var(--soft)}
#iss-app .pr .pd{width:58px;flex:0 0 58px}
#iss-app .pr .pd b{display:block;font-size:13.5px;font-weight:800;white-space:nowrap}
#iss-app .pr .pd span{display:block;font-size:12px;font-weight:650;margin-top:1px;white-space:nowrap}
#iss-app .pr .pm{flex:1;min-width:0}
#iss-app .pr .pt{font-size:15.5px;font-weight:800;white-space:nowrap}
#iss-app .pr .ps{font-size:12.5px;font-weight:600;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#iss-app .pr .el{flex:0 0 46px;height:46px;position:relative}
#iss-app .pr .el svg{display:block}
#iss-app .pr .el b{position:absolute;inset:0;display:grid;place-items:center;font-size:12px;font-weight:800}
#iss-app .pr .ps i{font-style:normal;font-weight:750;color:var(--accTx)}
#iss-app .pr.in{animation:iss-in .45s cubic-bezier(.2,.9,.25,1) both}
#iss-app .none{padding:22px 18px;text-align:center;font-size:14px;line-height:1.45}
#iss-app .foot{font-size:11.5px;line-height:1.5;text-align:center;margin:16px 12px 4px}
/* states */
#iss-app .sk{display:block;border-radius:10px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--tx) 11%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:iss-sh 1.3s linear infinite}
#iss-app .empty{padding:24px 20px;text-align:center}
#iss-app .empty .rg{width:62px;height:62px;margin:0 auto 10px;border-radius:50%;display:grid;place-items:center;color:var(--accTx);background:color-mix(in srgb,var(--acc) 14%,transparent)}
#iss-app .empty.err .rg{color:#e5484d;background:rgba(229,72,77,.12)}
#iss-app .empty h3{margin:0 0 6px;font-size:18px;font-weight:800}
#iss-app .empty p{margin:0 auto 14px;font-size:14px;line-height:1.45;max-width:26em}
#iss-app .tries{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:12px}
#root.iss #iss-app .tries button{min-height:38px;padding:0 14px;border-radius:999px;font-size:14px;font-weight:700;background:var(--soft);white-space:nowrap}
#root.iss #iss-app .btn{min-height:46px;padding:0 20px;border-radius:15px;font-size:15px;font-weight:750;background:var(--acc);color:#1b1203;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:8px}
/* sheets */
#iss-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#iss-app .scrim{position:absolute;inset:0;background:rgba(6,12,28,.45);opacity:0;transition:opacity .28s}
#root.iss #iss-app .sheet{max-height:90%!important}
#iss-app .sheet{position:relative;width:100%;display:flex;flex-direction:column;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#iss-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#9fb4e0)}
#iss-app .layer.open .scrim{opacity:1}
#iss-app .layer.open .sheet{transform:translateY(0)}
#iss-app .sheet.drag{transition:none}
#iss-app .grab{display:flex;justify-content:center;padding:8px 0 2px;touch-action:none}
#iss-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#iss-app .shh{display:flex;align-items:center;justify-content:space-between;padding:0 8px 0 18px;touch-action:none}
#iss-app .shh h3{margin:0;font-size:18px;font-weight:800;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root.iss #iss-app .ib{width:44px;height:44px;min-height:44px;border-radius:14px;display:grid;place-items:center;flex:0 0 44px}
#iss-app .ib:active{background:var(--soft)}
#iss-app .shb{overflow:auto;overscroll-behavior:contain;padding:4px 16px 8px;min-height:0;flex:1 1 auto}
#iss-app .srch{position:relative;margin:4px 0 6px}
#iss-app .srch svg{position:absolute;left:13px;top:50%;transform:translateY(-50%);opacity:.5}
#iss-app .srch input{width:100%;min-height:48px;border-radius:15px;border:1.5px solid transparent;background:var(--soft);color:var(--tx);padding:0 14px 0 40px;font:inherit;font-size:16px;outline:none;-webkit-appearance:none;appearance:none}
#iss-app .srch input::-webkit-search-cancel-button{display:none}
#iss-app .srch input:focus{border-color:color-mix(in srgb,var(--acc) 60%,transparent)}
#iss-app .grp{font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;margin:14px 4px 4px}
#iss-app .row{display:flex;align-items:center;gap:4px;border-radius:15px}
#iss-app .row.sel{background:color-mix(in srgb,var(--acc) 11%,transparent)}
#root.iss #iss-app .row .pk{flex:1;min-width:0;display:flex;align-items:center;gap:12px;min-height:56px;padding:6px 8px 6px 10px;text-align:left;font-size:15px;border-radius:15px}
#iss-app .row .pk:active{transform:none;background:var(--soft)}
#iss-app .row .gl{width:36px;height:36px;flex:0 0 36px;border-radius:12px;display:grid;place-items:center;background:var(--soft);color:var(--accTx)}
#iss-app .row .pl{flex:1;min-width:0}
#iss-app .row .pc{font-weight:800;font-size:15.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#iss-app .row .pn{font-size:12.5px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
#root.iss #iss-app .row .rm{width:44px;height:44px;min-height:44px;border-radius:12px;display:grid;place-items:center;color:color-mix(in srgb,var(--tx) 40%,transparent);flex:0 0 44px}
#iss-app .row .rm:active{background:rgba(229,72,77,.12);color:#e5484d}
#iss-app .msg{text-align:center;padding:18px 0;font-size:14px}
/* pass sheet */
#iss-app .bigdome{display:block;width:100%;max-width:270px!important;height:auto;margin:2px auto 6px}
#iss-app .tl3{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:8px 0 12px}
#iss-app .tl3>div{padding:10px 11px;border-radius:15px;background:var(--soft);min-width:0}
#iss-app .tl3 .tv{font-size:16px;font-weight:800;margin-top:3px;white-space:nowrap}
#iss-app .tl3 .ts{font-size:12px;font-weight:650;margin-top:2px;white-space:nowrap}
#iss-app .tl3>div.mx{background:color-mix(in srgb,var(--acc) 13%,transparent)}
#iss-app .how{font-size:14px;line-height:1.5;font-weight:550;margin:0 2px 8px}
#iss-app .how b{font-weight:800}
/* toast */
#iss-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 6px 6px 16px;border-radius:16px;background:#1d2433;color:#fff;font-size:14px;font-weight:650;box-shadow:0 12px 30px -8px rgba(0,0,0,.45);transform:translateY(160%);opacity:0;transition:transform .32s cubic-bezier(.2,.9,.25,1),opacity .25s;pointer-events:none}
#iss-app.dark .toast{background:#e9edf5;color:#121722}
#iss-app .toast.on{transform:none;opacity:1;pointer-events:auto}
#iss-app .toast span{flex:1;min-width:0}
#root.iss #iss-app .toast button{min-height:36px;padding:0 12px;border-radius:11px;font-weight:800;color:var(--acc);font-size:14px;white-space:nowrap}
#root.iss #iss-app.dark .toast button{color:#9a5500}
#iss-app .toast button:empty{display:none}
@keyframes iss-spin{to{transform:rotate(360deg)}}
@keyframes iss-sh{to{background-position:-200% 0}}
@keyframes iss-ping{0%{transform:scale(.55);opacity:.9}100%{transform:scale(1.9);opacity:0}}
@keyframes iss-beat{0%{transform:scale(1);opacity:.55}100%{transform:scale(2.8);opacity:0}}
@keyframes iss-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
#iss-app.paused *,#iss-app.paused *::after{animation-play-state:paused!important}
@media (prefers-reduced-motion:reduce){#iss-app *{animation:none!important;transition:none!important}}
`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'iss-app'
  root.appendChild(app)
  function applyTheme() {
    const t = ctx.theme || {}; const c = t.colors || {}
    const dark = t.dark != null ? !!t.dark : isDarkColor(c.background)
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  function isDarkColor(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '')
    if (!m) return false
    const n = parseInt(m[1], 16)
    return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < 128
  }
  applyTheme()
  if (ctx.paused) app.classList.add('paused')
  const isDark = () => app.classList.contains('dark')

  app.innerHTML = `
<div class="top">
  <div class="logo">${svg(I.station, 26, 2)}</div>
  <div class="ttl"><h1>ISS Tracker</h1><div class="live mut"><span class="dot" data-r="dot"></span><span data-r="live">Connecting to the station…</span></div></div>
  <div class="seg" data-r="units"><button data-u="km">km</button><button data-u="mi">mi</button></div>
</div>
<div class="scroll" data-r="scroll">
  <div data-r="warn"></div>
  <div class="mapc" data-r="mapc">
    <canvas data-r="cv" aria-label="World map with the ISS position"></canvas>
    <div class="mk jump" data-r="mk" hidden><span class="pg"></span><span class="pg b"></span><span class="core">${svg(I.station, 18, 2.2)}</span></div>
    <div class="mov tl" data-r="over" hidden>${svg(I.globe, 14, 2.2)}<span></span></div>
    <div class="seg vseg" data-r="view"><button data-v="follow">Follow</button><button data-v="world">World</button></div>
    <div class="mov bl" data-r="legend"><span><svg width="16" height="4" aria-hidden="true"><path d="M1 2h14" stroke="var(--acc)" stroke-width="2.6" stroke-linecap="round"/></svg>Past</span><span><svg width="18" height="4" aria-hidden="true"><path d="M1 2h16" stroke="var(--acc)" stroke-width="2.2" stroke-dasharray="4 3"/></svg>Next orbit</span><span><i class="n"></i>Night</span></div>
    <div class="mst" data-r="mst"><span class="sp"></span><p>Locating the station…</p></div>
  </div>
  <div class="card tele" data-r="tele">
    <div><div class="k mut">Altitude</div><div class="v" data-t="alt"><span class="sk" style="width:90px;height:26px"></span></div></div>
    <div><div class="k mut">Speed</div><div class="v" data-t="vel"><span class="sk" style="width:110px;height:26px"></span></div></div>
    <div><div class="k mut">Latitude</div><div class="v" data-t="lat"><span class="sk" style="width:84px;height:26px"></span></div></div>
    <div><div class="k mut">Longitude</div><div class="v" data-t="lon"><span class="sk" style="width:96px;height:26px"></span></div></div>
  </div>
  <div class="facts" data-r="facts"></div>
  <div class="sh"><h2>Next pass</h2><button class="city" data-act="places" data-r="city">${svg(I.pin, 15, 2.3)}<span>Choose city</span>${svg(I.chev, 14, 2.6)}</button></div>
  <div data-r="exb"></div>
  <div data-r="next"></div>
  <div class="sh" data-r="uph"><h2>Upcoming</h2><div class="seg" data-r="pf"><button data-f="all">All</button><button data-f="vis">Visible</button></div></div>
  <div data-r="list"></div>
  <div class="foot mut">Live position from wheretheiss.at, refreshed every 5 seconds. Passes are predicted from the station’s latest orbital elements (SGP4) and count from ${MIN_EL}° above the horizon. Map: Natural Earth.</div>
</div>
<div class="toast" role="status"><span></span><button></button></div>`
  const $ = (s, el = app) => el.querySelector(s)
  const R = (n) => $(`[data-r="${n}"]`)
  const scroller = R('scroll')
  const cv = R('cv')
  const g = cv.getContext('2d')
  const mapc = R('mapc')
  const mk = R('mk')

  // ── Toast ─────────────────────────────────────────────────────────────────
  const toastEl = $('.toast')
  let toastT = 0, toastAct = null
  function toast(msg, label = '', act = null) {
    toastEl.querySelector('span').textContent = msg
    toastEl.querySelector('button').textContent = label
    toastAct = act
    toastEl.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => toastEl.classList.remove('on'), act ? 5000 : 2600)
  }
  toastEl.querySelector('button').addEventListener('click', () => { const a = toastAct; toastAct = null; toastEl.classList.remove('on'); try { a?.() } catch {} })

  // ── Network ───────────────────────────────────────────────────────────────
  async function getJSON(url, cacheSeconds, timeoutMs = 15000) {
    if (!ctx.data || typeof ctx.data.http !== 'function') throw new Error('Network access isn’t available here.')
    const r = await ctx.data.http({ url, cacheSeconds, timeoutMs })
    if (!r) throw new Error('No answer from the server.')
    if (r.status === 429) throw new Error('The tracking service is busy. Trying again shortly.')
    if (r.status < 200 || r.status >= 300) throw new Error(`The tracking service answered ${r.status}. Please try again.`)
    let d = r.data
    if (d == null && r.text) { try { d = JSON.parse(r.text) } catch {} }
    if (d == null) throw new Error('The data came back unreadable.')
    return d
  }

  // ── Astronomy: the sun, and the station’s sunlight ────────────────────────
  function sunAt(ms) {
    const n = ms / 864e5 + 2440587.5 - 2451545
    const L = 280.46 + 0.9856474 * n
    const gm = (357.528 + 0.9856003 * n) * D2R
    const lam = (L + 1.915 * Math.sin(gm) + 0.02 * Math.sin(2 * gm)) * D2R
    const eps = (23.439 - 4e-7 * n) * D2R
    const x = Math.cos(lam), y = Math.cos(eps) * Math.sin(lam), z = Math.sin(eps) * Math.sin(lam)
    const gmst = (280.46061837 + 360.98564736629 * n) % 360
    return { x, y, z, dec: Math.asin(z) * R2D, lon: wrap(Math.atan2(y, x) * R2D - gmst) }
  }
  const sunEl = (lat, lon, s) => Math.asin(clamp(Math.sin(lat * D2R) * Math.sin(s.dec * D2R) + Math.cos(lat * D2R) * Math.cos(s.dec * D2R) * Math.cos((lon - s.lon) * D2R), -1, 1)) * R2D
  function sunlit(r, s) {
    const d = r.x * s.x + r.y * s.y + r.z * s.z
    if (d > 0) return true
    return r.x * r.x + r.y * r.y + r.z * r.z - d * d > RE * RE
  }

  // ── Orbit (SGP4 via satellite.js) ─────────────────────────────────────────
  function geoAt(ms) {
    if (!S || !satrec) return null
    const d = new Date(ms)
    const pv = S.propagate(satrec, d)
    if (!pv || !pv.position) return null
    const gd = S.eciToGeodetic(pv.position, S.gstime(d))
    return { lat: gd.latitude * R2D, lon: wrap(gd.longitude * R2D), h: gd.height, eci: pv.position }
  }
  function track(t0) {
    const out = []
    if (!S || !satrec) return out
    let prev = null
    for (let t = t0 - 46 * 60e3; t <= t0 + 94 * 60e3; t += 30e3) {
      const p = geoAt(t)
      if (!p) continue
      let lon = p.lon
      if (prev != null) { while (lon - prev > 180) lon -= 360; while (lon - prev < -180) lon += 360 }
      prev = lon
      out.push({ t, lat: p.lat, lon })
    }
    return out
  }
  const orbitMin = () => { const nm = satrec && satrec.no ? satrec.no : null; return nm ? (2 * Math.PI) / nm : null } // satrec.no is rad/min

  function computePasses(place, from) {
    const obs = { latitude: place.lat * D2R, longitude: place.lon * D2R, height: 0 }
    const look = (ms) => {
      const d = new Date(ms)
      const pv = S.propagate(satrec, d)
      if (!pv || !pv.position) return null
      const la = S.ecfToLookAngles(obs, S.eciToEcf(pv.position, S.gstime(d)))
      return { el: la.elevation * R2D, az: la.azimuth * R2D, eci: pv.position }
    }
    const up = (ms) => { const l = look(ms); return !!l && l.el >= MIN_EL }
    const edge = (a, b, rising) => { for (let i = 0; i < 14; i++) { const m = (a + b) / 2; if (up(m) === rising) b = m; else a = m } return rising ? b : a }
    const out = []
    const end = from + HOURS * 3600e3
    let t = from
    if (up(t)) { let b = t; while (up(b) && from - b < 20 * 60e3) b -= 30e3; t = b }
    let was = up(t)
    let start = was ? edge(t, t + 30e3, true) : 0
    for (t += 30e3; t <= end && out.length < 24; t += 30e3) {
      const u = up(t)
      if (u && !was) start = edge(t - 30e3, t, true)
      if (!u && was && start) {
        const stop = edge(t - 30e3, t, false)
        out.push(samplePass(place, look, start, stop))
        start = 0
      }
      was = u
    }
    return out.filter((p) => p.end > from)
  }
  function samplePass(place, look, start, stop) {
    const pts = []
    let max = null, visS = 0, visE = 0, dayN = 0
    for (let t = start; t <= stop + 1; t += Math.max(4000, (stop - start) / 60)) {
      const l = look(Math.min(t, stop)); if (!l) continue
      const s = sunAt(t)
      const se = sunEl(place.lat, place.lon, s)
      const lit = sunlit(l.eci, s)
      const vis = lit && se < -6
      if (se >= -6) dayN++
      if (vis) { if (!visS) visS = t; visE = t }
      const p = { t, el: Math.max(l.el, MIN_EL), az: l.az, vis }
      pts.push(p)
      if (!max || l.el > max.el) max = { t, el: l.el, az: l.az }
    }
    const first = pts[0], last = pts[pts.length - 1]
    const kind = visS ? 'vis' : dayN > pts.length / 2 ? 'day' : 'shadow'
    return { start, end: stop, max, rise: first, set: last, pts, kind, visS, visE }
  }

  // ── Places ────────────────────────────────────────────────────────────────
  const place = () => !storeReady ? null : places.find((p) => p.id === selId) || places[0] || (showExample ? EXAMPLE : null)
  async function loadPlaces() {
    try {
      const list = await ctx.store.list()
      places = (Array.isArray(list) ? list : [])
        .filter((r) => r && typeof r.key === 'string' && r.key.startsWith('place:') && r.value && num(r.value.lat) != null && num(r.value.lon) != null)
        .map((r) => r.value)
        .sort((a, b) => (a.at || 0) - (b.at || 0))
      storeErr = ''
    } catch (e) { storeErr = 'Your saved cities couldn’t load. ' + (e && e.message ? e.message : '') }
    storeReady = true
  }
  async function addPlace(p) {
    const rec = { id: String(p.id), name: p.name, admin: p.admin || '', country: p.country || '', cc: p.cc || '', lat: +p.lat, lon: +p.lon, tz: p.tz || '', at: Date.now() }
    const old = places.find((x) => x.id === rec.id)
    if (!old) {
      if (places.length >= MAX_PLACES) { toast(`You can keep up to ${MAX_PLACES} cities`); return }
      places.push(rec)
      try { await ctx.store.put('place:' + rec.id, rec) } catch { toast('Couldn’t save that city. Check your connection.') }
    }
    selId = rec.id
    savePrefs()
    passKey = ''
    paintPasses(); schedulePasses()
  }
  async function removePlace(id) {
    const p = places.find((x) => x.id === id); if (!p) return
    places = places.filter((x) => x.id !== id)
    if (selId === id) selId = places[0]?.id || null
    savePrefs(); passKey = ''; paintPasses(); schedulePasses()
    try { await ctx.store.delete('place:' + id) } catch { toast('Couldn’t remove it. Check your connection.') ; return }
    toast(`${p.name} removed`, 'Undo', () => addPlace(p))
  }

  // ── Time formatting in the place’s own zone ───────────────────────────────
  const fmtCache = new Map()
  function fmt(tz, opts) {
    const k = (tz || '') + JSON.stringify(opts)
    if (!fmtCache.has(k)) { let f; try { f = new Intl.DateTimeFormat(LOC, tz ? { ...opts, timeZone: tz } : opts) } catch { f = new Intl.DateTimeFormat(LOC, opts) } fmtCache.set(k, f) }
    return fmtCache.get(k)
  }
  const clock = (ms, tz) => fmt(tz, { hour: 'numeric', minute: '2-digit' }).format(ms).replace(/\s/g, '\u00a0') // keep “2:26 AM” on one line
  const dayKey = (ms, tz) => fmt(tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)
  const hourIn = (ms, tz) => +fmt(tz, { hour: 'numeric', hourCycle: 'h23' }).format(ms) % 24
  function dayLabel(ms, tz) {
    const k = dayKey(ms, tz), now = Date.now()
    if (k === dayKey(now, tz)) return hourIn(ms, tz) >= 18 ? 'Tonight' : 'Today'
    if (k === dayKey(now + 864e5, tz)) return 'Tomorrow'
    return fmt(tz, { weekday: 'long' }).format(ms)
  }
  const shortDay = (ms, tz) => { const l = dayLabel(ms, tz); return l === 'Tomorrow' ? 'Tmrw' : l === 'Today' || l === 'Tonight' ? l : fmt(tz, { weekday: 'short' }).format(ms) }
  function dur(ms) {
    const s = Math.max(0, Math.round(ms / 1000))
    const m = Math.floor(s / 60), r = s % 60
    return m ? `${m} min${r >= 30 && m < 3 ? ' ' + r + ' s' : ''}` : `${r} s`
  }
  function countdown(ms) {
    const s = Math.max(0, Math.floor(ms / 1000))
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60
    const u = (v, l) => `${v}<small>${l}</small>`
    if (d) return `${u(d, 'd')} ${u(h, 'h')}`
    if (h) return `${u(h, 'h')} ${u(String(m).padStart(2, '0'), 'm')}`
    return `${u(m, 'm')} ${u(String(x).padStart(2, '0'), 's')}`
  }

  // ── Map ───────────────────────────────────────────────────────────────────
  let W = 0, H = 0, dpr = 1
  let nightCv = null, nightAt = 0
  const COL = () => isDark()
    ? { ocean: '#0a1626', grid: 'rgba(140,170,220,.09)', land: '#1d2e48', coast: 'rgba(150,180,230,.22)', night: [0, 3, 12, 0.6], acc: '#ffb020', obs: '#7dd3fc', label: '#dbe6f7', halo: 'rgba(10,22,38,.85)' }
    : { ocean: '#d3e3f2', grid: 'rgba(40,80,130,.08)', land: '#fbf8f1', coast: 'rgba(70,100,140,.32)', night: [14, 26, 70, 0.4], acc: '#e58a00', obs: '#0369a1', label: '#16263d', halo: 'rgba(251,248,241,.9)' }
  function geom() {
    if (view === 'follow') return { k: W / 200, cLon: pos ? pos.lon : 0, cLat: 0 }
    return { k: W / 360, cLon: 0, cLat: 0 }
  }
  function sizeMap() {
    const w = Math.round(mapc.clientWidth || 358)
    const h = Math.round(w * (view === 'follow' ? 0.6 : 0.5))
    dpr = Math.min(3, window.devicePixelRatio || 1)
    if (w !== W || h !== H) {
      W = w; H = h
      cv.style.height = h + 'px'
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr)
    }
  }
  function buildNight(ms) {
    const s = sunAt(ms)
    if (!nightCv) { nightCv = document.createElement('canvas'); nightCv.width = 180; nightCv.height = 90 }
    const c = nightCv.getContext('2d')
    const img = c.createImageData(180, 90)
    const [r, gg, b, a] = COL().night
    for (let j = 0; j < 90; j++) {
      const lat = 90 - (j + 0.5) * 2
      for (let i = 0; i < 180; i++) {
        const lon = -180 + (i + 0.5) * 2
        const e = sunEl(lat, lon, s)
        const f = clamp((0.5 - e) / 12, 0, 1)
        const o = (j * 180 + i) * 4
        img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = Math.round(255 * a * f * f * (3 - 2 * f))
      }
    }
    c.putImageData(img, 0, 0)
    nightAt = ms
    return s
  }
  function drawMap() {
    mapc.classList.toggle('w', view === 'world')
    R('legend').hidden = !(pos && satrec)
    sizeMap()
    if (!W || !H) return
    const C = COL()
    const { k, cLon, cLat } = geom()
    const X = (lon) => W / 2 + (lon - cLon) * k
    const Y = (lat) => H / 2 - (lat - cLat) * k
    const now = pos ? pos.ts * 1000 : Date.now()
    const shifts = [-360, 0, 360].filter((sh) => X(-180 + sh) < W && X(180 + sh) > 0)
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = C.ocean; g.fillRect(0, 0, W, H)
    // graticule
    g.strokeStyle = C.grid; g.lineWidth = 1
    g.beginPath()
    for (let lat = -60; lat <= 60; lat += 30) { const y = Math.round(Y(lat)) + 0.5; g.moveTo(0, y); g.lineTo(W, y) }
    for (const sh of shifts) for (let lon = -180; lon < 180; lon += 30) { const x = Math.round(X(lon + sh)) + 0.5; if (x > 0 && x < W) { g.moveTo(x, 0); g.lineTo(x, H) } }
    g.stroke()
    // land
    if (landPath) {
      for (const sh of shifts) {
        g.setTransform(dpr * k, 0, 0, -dpr * k, dpr * X(sh), dpr * (H / 2 + cLat * k))
        g.fillStyle = C.land; g.fill(landPath)
        g.strokeStyle = C.coast; g.lineWidth = 0.9 / k; g.stroke(landPath)
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    // night side (rebuilt every 2 min — the terminator crawls 0.5° a minute)
    let sun = sunAt(now)
    if (!nightCv || Math.abs(now - nightAt) > 120e3 || nightCv.dataset.theme !== String(isDark())) { sun = buildNight(now); nightCv.dataset.theme = String(isDark()) }
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'
    for (const sh of shifts) g.drawImage(nightCv, X(-180 + sh), Y(90), 360 * k, 180 * k)
    // the sun’s zenith
    for (const sh of shifts) {
      const x = X(sun.lon + sh), y = Y(sun.dec)
      if (x < -20 || x > W + 20) continue
      const gr = g.createRadialGradient(x, y, 0, x, y, 22)
      gr.addColorStop(0, 'rgba(255,214,90,.55)'); gr.addColorStop(1, 'rgba(255,214,90,0)')
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, 22, 0, 6.2832); g.fill()
      g.fillStyle = '#ffd25a'; g.beginPath(); g.arc(x, y, 4, 0, 6.2832); g.fill()
    }
    if (pos) {
      // visibility footprint: everyone inside sees the station above their horizon
      const ang = (num(pos.foot) || 4500) / 2 / RE
      const ring = []
      const la1 = pos.lat * D2R, lo1 = pos.lon * D2R
      let prev = null
      for (let b = 0; b <= 360; b += 6) {
        const br = b * D2R
        const la2 = Math.asin(Math.sin(la1) * Math.cos(ang) + Math.cos(la1) * Math.sin(ang) * Math.cos(br))
        let lo2 = (lo1 + Math.atan2(Math.sin(br) * Math.sin(ang) * Math.cos(la1), Math.cos(ang) - Math.sin(la1) * Math.sin(la2))) * R2D
        if (prev != null) { while (lo2 - prev > 180) lo2 -= 360; while (lo2 - prev < -180) lo2 += 360 }
        prev = lo2
        ring.push([lo2, la2 * R2D])
      }
      const issLonNear = nearLon(pos.lon, cLon)
      for (const sh of [-360, 0, 360]) {
        const off = issLonNear - pos.lon + sh
        g.beginPath()
        ring.forEach(([lo, la], i) => { const x = X(lo + off), y = Y(la); i ? g.lineTo(x, y) : g.moveTo(x, y) })
        g.closePath()
        g.fillStyle = hexA(C.acc, 0.11); g.fill()
        g.setLineDash([3, 4]); g.strokeStyle = hexA(C.acc, 0.6); g.lineWidth = 1.2; g.stroke(); g.setLineDash([])
      }
      // ground track: 46 min back (solid), one orbit ahead (dashed)
      const tr = track(now)
      if (tr.length > 2) {
        const base = issLonNear - (tr.find((p) => p.t >= now) || tr[0]).lon
        for (const sh of [-360, 0, 360]) {
          const off = base + sh
          g.lineCap = 'round'; g.lineJoin = 'round'
          g.beginPath(); let started = false
          for (const p of tr) { if (p.t > now) break; const x = X(p.lon + off), y = Y(p.lat); started ? g.lineTo(x, y) : g.moveTo(x, y); started = true }
          g.lineTo(X(pos.lon - pos.lon + issLonNear + sh), Y(pos.lat))
          g.strokeStyle = hexA(C.acc, 0.95); g.lineWidth = 2.6; g.stroke()
          g.beginPath(); started = false
          g.moveTo(X(issLonNear + sh), Y(pos.lat)); started = true
          for (const p of tr) { if (p.t <= now) continue; g.lineTo(X(p.lon + off), Y(p.lat)) }
          g.setLineDash([5, 6]); g.strokeStyle = hexA(C.acc, 0.75); g.lineWidth = 2; g.stroke(); g.setLineDash([])
        }
      }
    }
    // observer
    const pl = place()
    if (pl) {
      const lonN = nearLon(pl.lon, cLon)
      const x = X(lonN), y = clamp(Y(pl.lat), 6, H - 6)
      g.fillStyle = hexA(C.obs, 0.22); g.beginPath(); g.arc(x, y, 9, 0, 6.2832); g.fill()
      g.fillStyle = C.obs; g.beginPath(); g.arc(x, y, 4.2, 0, 6.2832); g.fill()
      g.strokeStyle = '#fff'; g.lineWidth = 1.6; g.stroke()
      g.font = '700 11px -apple-system,BlinkMacSystemFont,system-ui,sans-serif'
      const tw = g.measureText(pl.name).width
      const busy = overlayRects()
      const fits = ([lx, ly]) => lx > 4 && lx + tw < W - 4 && ly - 10 > 2 && ly + 3 < H - 2 && !busy.some((r) => lx < r.r + 3 && lx + tw > r.l - 3 && ly - 10 < r.b + 2 && ly + 3 > r.t - 2)
      const spot = [[x + 10, y + 4], [x - 10 - tw, y + 4], [x - tw / 2, y + 22], [x - tw / 2, y - 12]].find(fits)
      if (x > 6 && x < W - 6 && spot) {
        g.lineWidth = 3; g.strokeStyle = C.halo; g.strokeText(pl.name, spot[0], spot[1])
        g.fillStyle = C.label; g.fillText(pl.name, spot[0], spot[1])
      }
    }
    placeMarker(X, Y, cLon, now)
  }
  function overlayRects() {
    const out = []
    for (const el of [R('over'), R('view'), R('legend')]) {
      if (!el || el.hidden || !el.offsetWidth) continue
      out.push({ l: el.offsetLeft, t: el.offsetTop, r: el.offsetLeft + el.offsetWidth, b: el.offsetTop + el.offsetHeight })
    }
    return out
  }
  function nearLon(lon, c) { let l = lon; while (l - c > 180) l -= 360; while (l - c < -180) l += 360; return l }
  function hexA(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})` }
  let mkLast = null
  function placeMarker(X, Y, cLon, now) {
    if (!pos) { mk.hidden = true; return }
    mk.hidden = false
    const x = X(nearLon(pos.lon, cLon)), y = Y(pos.lat)
    const jump = !mkLast || mkLast.view !== view || Math.abs(mkLast.x - x) > 60
    mk.classList.toggle('jump', jump)
    mk.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`
    mkLast = { x, view }
    // heading from the predicted track (screen space: north up)
    const a = geoAt(now), b = geoAt(now + 60e3)
    if (a && b) {
      let dl = b.lon - a.lon; if (dl > 180) dl -= 360; if (dl < -180) dl += 360
      const ang = Math.atan2(-(b.lat - a.lat), dl) * R2D
      mk.querySelector('svg').style.transform = `rotate(${ang.toFixed(0)}deg)`
    }
    mk.classList.toggle('stale', !fresh())
  }
  const fresh = () => !!pos && liveOk && Date.now() - pos.ts * 1000 < 60e3

  function paintMapState() {
    const m = R('mst')
    if (pos) { m.hidden = true; return }
    m.hidden = false
    if (posErr) m.innerHTML = `<p><b>Can’t reach the station right now.</b><br><span class="mut">${esc(posErr)}</span></p><button class="btn" data-act="retry">${svg(I.refresh, 18, 2.2)}Retry</button>`
    else m.innerHTML = '<span class="sp"></span><p>Locating the station…</p>'
  }

  // ── Telemetry ─────────────────────────────────────────────────────────────
  function paintTele() {
    const set = (k, txt) => { const el = $(`[data-t="${k}"]`); if (el) el.innerHTML = txt }
    if (!pos) { if (posErr) for (const k of ['alt', 'vel', 'lat', 'lon']) set(k, '<span class="mut">—</span>'); return }
    const f = units === 'mi' ? 0.621371 : 1
    const u = units === 'mi' ? 'mi' : 'km'
    const tw = (k, v, render) => { const from = shown[k]; shown[k] = v; tween(k, from, v, (x) => set(k, render(x))) }
    tw('alt', pos.alt * f, (x) => `${nf0.format(x)}<small>${u}</small>`)
    tw('vel', pos.vel * f, (x) => `${nf0.format(x)}<small>${units === 'mi' ? 'mph' : 'km/h'}</small>`)
    tw('lat', pos.lat, (x) => `${nf2.format(Math.abs(x))}°<small>${x >= 0 ? 'N' : 'S'}</small>`)
    tw('lon', pos.lon, (x) => `${nf2.format(Math.abs(x))}°<small>${x >= 0 ? 'E' : 'W'}</small>`)
  }
  function paintFacts() {
    const el = R('facts')
    if (!pos && posErr) { el.innerHTML = ''; return }
    if (!pos) { el.innerHTML = '<div class="fact"><span class="sk" style="width:150px;height:30px"></span></div><div class="fact"><span class="sk" style="width:130px;height:30px"></span></div>'; return }
    const lit = pos.vis !== 'eclipsed'
    const per = orbitMin()
    const f = units === 'mi' ? 0.621371 : 1
    const local = localThere()
    el.innerHTML = `
<div class="fact ${lit ? 'lit' : 'dk'}"><span class="fi">${svg(lit ? I.sun : I.shade, 17, 2.2)}</span><div><b>${lit ? 'In sunlight' : 'In Earth’s shadow'}</b><span class="mut">${lit ? 'Solar arrays charging' : 'Running on batteries'}</span></div></div>
${local ? `<div class="fact"><span class="fi">${svg(I.ring, 17, 2.2)}</span><div><b>${esc(local.time)}</b><span class="mut">${esc(local.label)}</span></div></div>` : ''}
${per ? `<div class="fact"><span class="fi">${svg(I.orbit, 17, 2.2)}</span><div><b>${per.toFixed(1)} min / orbit</b><span class="mut">${(1440 / per).toFixed(1)} sunrises a day</span></div></div>` : ''}
<div class="fact"><span class="fi">${svg(I.eye, 17, 2.2)}</span><div><b>${nf0.format((num(pos.foot) || 0) * f)} ${units === 'mi' ? 'mi' : 'km'} wide</b><span class="mut">Area that can see it</span></div></div>`
  }
  function localThere() {
    if (!pos) return null
    const ms = pos.ts * 1000
    if (over && over.tz && over.tz !== '??' && !/^Etc\//.test(over.tz)) {
      try { return { time: new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit', timeZone: over.tz }).format(ms), label: 'Local time below' } } catch {}
    }
    const solar = ((ms / 60e3 + pos.lon * 4) % 1440 + 1440) % 1440
    const d = new Date(Date.UTC(2000, 0, 1, 0, Math.round(solar)))
    return { time: new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(d), label: 'Solar time below' }
  }
  function paintOver() {
    const el = R('over')
    if (!pos || !over) { el.hidden = true; return }
    el.hidden = false
    el.querySelector('span').textContent = over.cc && over.cc !== '??' ? `Over ${countryName(over.cc)}` : 'Over open water'
  }

  // ── Header status ─────────────────────────────────────────────────────────
  function ago(ms) { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago` }
  function paintLive() {
    const dot = R('dot'), t = R('live')
    if (pos && fresh() && !posErr) { dot.className = 'dot on'; t.textContent = `Live · updated ${ago(Date.now() - pos.ts * 1000)}` }
    else if (pos) { dot.className = 'dot off'; t.textContent = `${posErr ? 'Offline' : 'Reconnecting'} · last fix ${ago(Date.now() - pos.ts * 1000)}` }
    else if (posErr) { dot.className = 'dot off'; t.textContent = 'Offline' }
    else { dot.className = 'dot'; t.textContent = 'Connecting to the station…' }
  }
  function paintWarn() {
    const el = R('warn')
    const msgs = []
    if (pos && posErr) msgs.push(`<div class="warn"><span>Showing the last known position. ${esc(posErr)}</span><button data-act="retry">Retry</button></div>`)
    if (storeErr) msgs.push(`<div class="warn"><span>${esc(storeErr)}</span><button data-act="restore">Retry</button></div>`)
    el.innerHTML = msgs.join('')
  }
  function paintSegs() {
    for (const b of R('units').children) b.classList.toggle('on', b.dataset.u === units)
    for (const b of R('view').children) b.classList.toggle('on', b.dataset.v === view)
    for (const b of R('pf').children) b.classList.toggle('on', b.dataset.f === pf)
  }

  // ── Passes UI ─────────────────────────────────────────────────────────────
  function dome(p, size, big) {
    const c = size / 2, r = c - (big ? 18 : 6)
    const P = (az, el) => { const rr = ((90 - clamp(el, 0, 90)) / 90) * r; return [c + rr * Math.sin(az * D2R), c - rr * Math.cos(az * D2R)] }
    const tx = `color-mix(in srgb,var(--tx) 22%,transparent)`
    let s = `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="${big ? 'bigdome' : 'dome'}" aria-hidden="true">`
    s += `<circle cx="${c}" cy="${c}" r="${r}" fill="color-mix(in srgb,var(--acc) 6%,transparent)" stroke="${tx}" stroke-width="1.2"/>`
    for (const e of [30, 60]) s += `<circle cx="${c}" cy="${c}" r="${((90 - e) / 90) * r}" fill="none" stroke="${tx}" stroke-width="1" stroke-dasharray="2 4"/>`
    s += `<path d="M${c} ${c - r}V${c + r}M${c - r} ${c}H${c + r}" stroke="${tx}" stroke-width="1" stroke-dasharray="2 4"/>`
    if (big) {
      const lb = (t, x, y) => `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle" font-size="12" font-weight="800" fill="color-mix(in srgb,var(--tx) 55%,transparent)">${t}</text>`
      s += lb('N', c, 8) + lb('S', c, size - 8) + lb('E', size - 8, c) + lb('W', 8, c)
      s += `<text x="${c + 4}" y="${c - ((90 - 30) / 90) * r - 6}" font-size="10" font-weight="700" fill="color-mix(in srgb,var(--tx) 40%,transparent)">30°</text>`
      s += `<text x="${c + 4}" y="${c - ((90 - 60) / 90) * r - 6}" font-size="10" font-weight="700" fill="color-mix(in srgb,var(--tx) 40%,transparent)">60°</text>`
    } else {
      s += `<text x="${c}" y="${c - r + 9}" text-anchor="middle" font-size="9" font-weight="800" fill="color-mix(in srgb,var(--tx) 45%,transparent)">N</text>`
    }
    const pts = p.pts.map((q) => P(q.az, q.el))
    const d = pts.map((q, i) => `${i ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join('')
    s += `<path d="${d}" fill="none" stroke="color-mix(in srgb,var(--tx) 35%,transparent)" stroke-width="${big ? 2.5 : 2}" stroke-dasharray="4 4" stroke-linecap="round"/>`
    // visible stretch, solid amber
    let seg = ''
    p.pts.forEach((q, i) => { if (q.vis) seg += `${seg && p.pts[i - 1]?.vis ? 'L' : 'M'}${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)}` })
    if (seg) s += `<path d="${seg}" fill="none" stroke="var(--acc)" stroke-width="${big ? 5 : 3.5}" stroke-linecap="round" stroke-linejoin="round"/>`
    const [sx, sy] = pts[0], [ex, ey] = pts[pts.length - 1], [mx, my] = P(p.max.az, p.max.el)
    s += `<circle cx="${sx}" cy="${sy}" r="${big ? 5 : 3.5}" fill="var(--card)" stroke="var(--acc)" stroke-width="2"/>`
    const la = pts[pts.length - 2] || pts[0], ang = Math.atan2(ey - la[1], ex - la[0]) * R2D
    const ah = big ? 9 : 6
    s += `<path d="M${-ah} ${-ah * 0.7}L0 0L${-ah} ${ah * 0.7}" transform="translate(${ex} ${ey}) rotate(${ang.toFixed(0)})" fill="none" stroke="var(--acc)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
    s += `<circle cx="${mx}" cy="${my}" r="${big ? 7 : 5}" fill="var(--acc)" stroke="var(--card)" stroke-width="2"/>`
    return s + '</svg>'
  }
  function badge(p) {
    if (p.kind === 'vis') return `<span class="badge vis">${svg(I.eye, 13, 2.6)}Visible to the naked eye</span>`
    if (p.kind === 'day') return `<span class="badge day">${svg(I.sun, 13, 2.4)}Daylight · hard to spot</span>`
    return `<span class="badge shadow">${svg(I.shade, 13, 2.4)}In Earth’s shadow · not visible</span>`
  }
  function paintCity() {
    const pl = place()
    R('city').querySelector('span').textContent = pl ? pl.name : 'Choose city'
    R('exb').innerHTML = pl && pl.example ? `<div class="ex"><span><b>Example city.</b> Pick yours to see when the station flies over you.</span><button data-act="rmex">Remove</button></div>` : ''
  }
  function paintPasses() {
    paintCity()
    const pl = place()
    const next = R('next'), list = R('list'), uph = R('uph')
    if (!pl && storeReady) {
      uph.hidden = true; list.innerHTML = ''
      next.innerHTML = `<div class="card empty"><div class="rg">${svg(I.pin, 28, 2)}</div><h3>Where are you watching from?</h3><p>Pick a city and we’ll tell you when the ISS crosses your sky — and whether you’ll see it shine.</p><button class="btn" data-act="places">${svg(I.search, 18, 2.4)}Find my city</button><div class="tries">${PICKS.map((p) => `<button data-pick="${p.id}">${esc(p.name)}</button>`).join('')}</div></div>`
      return
    }
    if (pl && (passState === 'error' || orbitState === 'error')) {
      uph.hidden = true; list.innerHTML = ''
      next.innerHTML = `<div class="card empty err"><div class="rg">${svg(I.orbit, 28, 2)}</div><h3>Pass predictions unavailable</h3><p>${esc(orbitErr || 'The orbit data couldn’t be loaded.')}</p><button class="btn" data-act="retryorbit">${svg(I.refresh, 18, 2.2)}Retry</button></div>`
      return
    }
    if (!pl || !passes || passFor !== pl.id) {
      uph.hidden = false
      next.innerHTML = `<div class="card hero"><div class="hl"><span class="sk" style="width:120px;height:13px"></span><span class="sk" style="width:170px;height:38px;margin:8px 0"></span><span class="sk" style="width:200px;height:14px"></span></div><span class="sk" style="width:112px;height:112px;border-radius:50%;flex:0 0 112px"></span></div>`
      list.innerHTML = `<div class="card plist">${[0, 1, 2].map(() => `<div class="pr"><span class="sk" style="width:48px;height:30px"></span><span class="sk" style="flex:1;height:30px"></span><span class="sk" style="width:40px;height:40px;border-radius:50%"></span></div>`).join('')}</div>`
      return
    }
    const now = Date.now()
    const live = passes.filter((p) => p.end > now)
    if (!live.length) {
      uph.hidden = true; list.innerHTML = ''
      next.innerHTML = `<div class="card none mut">The ISS doesn’t climb ${MIN_EL}° above ${esc(pl.name)}’s horizon in the next ${HOURS / 24} days. Its orbit is tilted 51.6°, so it rarely reaches the far north or south.</div>`
      return
    }
    const n = live[0]
    const tz = pl.tz
    const inNow = n.start <= now
    heroKey = n.start + '|' + inNow + '|' + pf
    next.innerHTML = `<button class="card hero" data-pass="${n.start}">
<div class="hl"><div class="when">${inNow ? 'Overhead now · ends in' : `${esc(dayLabel(n.start, tz))} · ${esc(clock(n.start, tz))}`}</div>
<div class="cd" data-r="cd">${countdown((inNow ? n.end : n.start) - now)}</div>
<div class="det">${inNow ? `Look <b>${DIRW[dir(n.max.az)]}</b>, up to <b>${Math.round(n.max.el)}°</b> high · sets <b>${dir(n.set.az)}</b> at ${esc(clock(n.end, tz))}` : `Rises&nbsp;<b>${dir(n.rise.az)}</b>, peaks&nbsp;<b>${Math.round(n.max.el)}°</b>&nbsp;${dir(n.max.az)}, sets&nbsp;<b>${dir(n.set.az)}</b>&nbsp;·&nbsp;${dur(n.end - n.start).replace(/ /g, '&nbsp;')}`}</div>
${inNow && n.kind === 'vis' ? `<span class="badge now">${svg(I.eye, 13, 2.6)}Look up now</span>` : badge(n)}</div>
${dome(n, 112, false)}</button>`
    uph.hidden = false
    const rest = live.slice(1).filter((p) => pf === 'all' || p.kind === 'vis').slice(0, 10)
    if (!rest.length) { list.innerHTML = `<div class="card none mut">${pf === 'vis' ? `No other naked-eye passes in the next ${HOURS / 24} days. They come in runs a few weeks apart — around dawn or dusk.` : 'No other passes in this window.'}</div>`; return }
    list.innerHTML = `<div class="card plist">${rest.map((p, i) => {
      const fr = clamp(p.max.el / 90, 0, 1), rr = 17, cf = 2 * Math.PI * rr
      return `<button class="pr in" style="animation-delay:${i * 35}ms" data-pass="${p.start}">
<div class="pd"><b>${esc(shortDay(p.start, tz))}</b><span class="mut">${esc(fmt(tz, { month: 'short', day: 'numeric' }).format(p.start))}</span></div>
<div class="pm"><div class="pt">${esc(clock(p.start, tz))}</div><div class="ps mut">${dir(p.rise.az)} → ${dir(p.set.az)} · ${dur(p.end - p.start)}${p.kind === 'vis' ? ' · <i>visible</i>' : p.kind === 'day' ? ' · daylight' : ' · in shadow'}</div></div>
<div class="el"><svg width="46" height="46" viewBox="0 0 46 46"><circle cx="23" cy="23" r="${rr}" fill="none" stroke="var(--hair)" stroke-width="4"/><circle cx="23" cy="23" r="${rr}" fill="none" stroke="${p.kind === 'vis' ? 'var(--acc)' : 'color-mix(in srgb,var(--tx) 35%,transparent)'}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${(cf * fr).toFixed(1)} ${cf.toFixed(1)}" transform="rotate(-90 23 23)"/></svg><b>${Math.round(p.max.el)}°</b></div></button>`
    }).join('')}</div>`
  }
  let heroKey = ''
  function tickHero() {
    const pl = place(); const el = R('cd')
    if (!pl || !passes || !el) return
    const n = passes.find((p) => p.end > Date.now())
    if (!n) return
    const inNow = n.start <= Date.now()
    if (heroKey !== n.start + '|' + inNow + '|' + pf) { paintPasses(); return }
    el.innerHTML = countdown((inNow ? n.end : n.start) - Date.now())
  }
  let passJob = 0
  function schedulePasses() {
    const pl = place()
    if (!pl || !satrec) return
    const key = pl.id + '|' + (tle ? tle.at : '')
    const stale = passes && passes.length && Date.now() > passes[0].end
    if (key === passKey && !stale && passes && Date.now() - (passes.at || 0) < 3600e3) return
    clearTimeout(passJob)
    passJob = setTimeout(() => {
      if (!alive) return
      try {
        const res = computePasses(pl, Date.now())
        res.at = Date.now()
        passes = res; passFor = pl.id; passKey = key; passState = 'ok'
      } catch (e) { passState = 'error'; orbitErr = 'Couldn’t compute the passes: ' + (e && e.message ? e.message : 'unknown error') }
      paintPasses()
    }, 30)
  }

  // ── Sheets ────────────────────────────────────────────────────────────────
  let layer = null
  function openSheet(title, body, onMount) {
    closeSheet(true)
    layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim" data-close></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grab"><span></span></div><div class="shh"><h3>${esc(title)}</h3><button class="ib" data-close aria-label="Close">${svg(I.x, 20, 2.3)}</button></div><div class="shb">${body}</div></div>`
    app.appendChild(layer)
    const sh = layer.querySelector('.sheet')
    requestAnimationFrame(() => requestAnimationFrame(() => layer && layer.classList.add('open')))
    let y0 = null, dy = 0
    const down = (e) => { y0 = e.clientY; dy = 0; sh.classList.add('drag'); try { e.target.setPointerCapture(e.pointerId) } catch {} }
    const move = (e) => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); sh.style.transform = `translateY(${dy}px)` }
    const up = () => { if (y0 == null) return; y0 = null; sh.classList.remove('drag'); sh.style.transform = ''; if (dy > 90) closeSheet() }
    for (const h of [layer.querySelector('.grab'), layer.querySelector('.shh')]) {
      h.addEventListener('pointerdown', down); h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up)
    }
    onMount && onMount(layer.querySelector('.shb'))
  }
  function closeSheet(now) {
    if (!layer) return
    const l = layer; layer = null
    clearTimeout(searchT)
    if (now) { l.remove(); return }
    l.classList.remove('open')
    setTimeout(() => l.remove(), 340)
  }
  let searchT = 0, searchSeq = 0
  function placesSheet() {
    const cur = place()
    const saved = places.map((p) => `<div class="row ${cur && cur.id === p.id ? 'sel' : ''}"><button class="pk" data-sel="${esc(p.id)}"><span class="gl">${svg(I.pin, 18, 2.2)}</span><span class="pl"><div class="pc">${esc(p.name)}</div><div class="pn mut">${esc([p.admin, p.country].filter(Boolean).join(', '))}</div></span></button><button class="rm" data-rm="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${svg(I.x, 18, 2.3)}</button></div>`).join('')
    const picks = PICKS.filter((p) => !places.some((x) => x.id === p.id))
    openSheet('Your city', `
<div class="srch">${svg(I.search, 18, 2.3)}<input type="search" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder="Search a city" aria-label="Search a city"></div>
<div data-r="res"></div>
${saved ? `<div class="grp mut">Saved</div>${saved}` : ''}
${cur && cur.example ? `<div class="grp mut">Example</div><div class="row sel"><button class="pk" data-sel="example"><span class="gl">${svg(I.pin, 18, 2.2)}</span><span class="pl"><div class="pc">${esc(EXAMPLE.name)}</div><div class="pn mut">Sample city — remove it anytime</div></span></button><button class="rm" data-act="rmex" aria-label="Remove example">${svg(I.x, 18, 2.3)}</button></div>` : ''}
${picks.length ? `<div class="grp mut">Popular</div><div class="tries" style="justify-content:flex-start;margin-top:6px">${picks.map((p) => `<button data-pick="${p.id}">${esc(p.name)}</button>`).join('')}</div>` : ''}`, (body) => {
      const inp = body.querySelector('input'), res = body.querySelector('[data-r="res"]')
      inp.addEventListener('input', () => {
        clearTimeout(searchT)
        const q = inp.value.trim()
        if (q.length < 2) { res.innerHTML = ''; return }
        res.innerHTML = '<div class="msg mut">Searching…</div>'
        searchT = setTimeout(() => search(q, res), 350)
      })
    })
  }
  let results = []
  async function search(q, res) {
    const seq = ++searchSeq
    try {
      const d = await getJSON(`${GEO}?name=${encodeURIComponent(q)}&count=8&language=en&format=json`, 86400)
      if (seq !== searchSeq || !alive) return
      results = (Array.isArray(d.results) ? d.results : []).filter((r) => num(r.latitude) != null && num(r.longitude) != null)
        .map((r) => ({ id: String(r.id), name: r.name, admin: r.admin1 || '', country: r.country || '', cc: r.country_code || '', lat: r.latitude, lon: r.longitude, tz: r.timezone || '' }))
      res.innerHTML = results.length
        ? results.map((r, i) => `<div class="row"><button class="pk" data-geo="${i}"><span class="gl">${svg(I.globe, 18, 2.2)}</span><span class="pl"><div class="pc">${esc(r.name)}</div><div class="pn mut">${esc([r.admin, r.country].filter(Boolean).join(', '))}</div></span></button></div>`).join('')
        : `<div class="msg mut">No place called “${esc(q)}”.</div>`
    } catch (e) {
      if (seq !== searchSeq || !alive) return
      res.innerHTML = `<div class="msg mut">Search failed: ${esc(e.message)}</div>`
    }
  }
  function passSheet(p) {
    const pl = place(); if (!pl) return
    const tz = pl.tz
    const col = (k, t, a, e, cls = '') => `<div class="${cls}"><div class="k mut">${k}</div><div class="tv">${esc(clock(t, tz))}</div><div class="ts mut">${a} · ${Math.round(e)}°</div></div>`
    const how = p.kind === 'vis'
      ? `Look for a <b>bright, steady star moving fast</b> — no blinking, no colors. It’s lit by the sun from <b>${esc(clock(p.visS, tz))}</b>${p.visE > p.visS ? ` to <b>${esc(clock(p.visE, tz))}</b>` : ''}${p.visE < p.end - 15e3 ? ', then fades as it slips into Earth’s shadow' : ''}.`
      : p.kind === 'day'
        ? 'The sun is up at your place during this pass, so the station won’t stand out against the bright sky.'
        : 'The station is in Earth’s shadow for this whole pass — no sunlight to reflect, so it stays invisible.'
    openSheet(`${dayLabel(p.start, tz)}, ${fmt(tz, { month: 'long', day: 'numeric' }).format(p.start)}`, `
${dome(p, 270, true)}
<div style="text-align:center">${badge(p)}</div>
<div class="tl3">${col('Rises', p.start, dir(p.rise.az), p.rise.el)}${col('Highest', p.max.t, dir(p.max.az), p.max.el, 'mx')}${col('Sets', p.end, dir(p.set.az), p.set.el)}</div>
<p class="how">${how}</p>
<p class="how mut" style="font-size:12.5px">Times in ${esc(pl.name)} time${tz ? ` (${esc(tz.replace(/_/g, ' '))})` : ''}. Elevation is degrees above the horizon: 90° is straight up. Predictions drift by a few seconds as the orbit decays.</p>`)
  }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    const b = e.target.closest('button,[data-close]'); if (!b || !app.contains(b)) return
    if (b.hasAttribute('data-close')) { closeSheet(); return }
    if (b.dataset.u && b.dataset.u !== units) { units = b.dataset.u; for (const k in shown) shown[k] = null; savePrefs(); paintSegs(); paintTele(); paintFacts(); return }
    if (b.dataset.v && b.dataset.v !== view) { view = b.dataset.v; savePrefs(); paintSegs(); drawMap(); return }
    if (b.dataset.f && b.dataset.f !== pf) { pf = b.dataset.f; savePrefs(); paintSegs(); paintPasses(); return }
    if (b.dataset.pass) { const p = passes && passes.find((x) => x.start === +b.dataset.pass); if (p) passSheet(p); return }
    if (b.dataset.pick) { const p = PICKS.find((x) => x.id === b.dataset.pick); if (p) { closeSheet(); addPlace(p); toast(`Tracking passes over ${p.name}`) } return }
    if (b.dataset.geo) { const p = results[+b.dataset.geo]; if (p) { closeSheet(); addPlace(p); toast(`Tracking passes over ${p.name}`) } return }
    if (b.dataset.sel) { selId = b.dataset.sel === 'example' ? null : b.dataset.sel; savePrefs(); passKey = ''; closeSheet(); paintPasses(); schedulePasses(); drawMap(); return }
    if (b.dataset.rm) { removePlace(b.dataset.rm); closeSheet(); drawMap(); return }
    const act = b.dataset.act
    if (act === 'places') placesSheet()
    else if (act === 'rmex') {
      showExample = false; savePrefs(); passKey = ''; closeSheet(); paintPasses(); schedulePasses(); drawMap()
      toast('Example removed', 'Undo', () => { showExample = true; savePrefs(); passKey = ''; paintPasses(); schedulePasses(); drawMap() })
    } else if (act === 'retry') { fails = 0; posErr = ''; paintMapState(); paintLive(); paintWarn(); if (!landPath) loadLand(); poll() }
    else if (act === 'retryorbit') { orbitState = 'loading'; passState = 'idle'; orbitErr = ''; paintPasses(); loadOrbit(true) }
    else if (act === 'restore') { loadPlaces().then(() => { paintWarn(); paintPasses(); schedulePasses(); drawMap() }) }
  })

  // ── Loading ───────────────────────────────────────────────────────────────
  let polling = false
  async function poll() {
    clearTimeout(pollT)
    if (!alive || polling) return
    polling = true
    try {
      const d = await getJSON(SAT, 4, 10000)
      const p = { lat: num(d.latitude), lon: num(d.longitude), alt: num(d.altitude), vel: num(d.velocity), vis: d.visibility, foot: num(d.footprint), ts: num(d.timestamp) }
      if (p.lat == null || p.lon == null || p.ts == null) throw new Error('The position came back incomplete.')
      if (d.units === 'miles') { p.alt *= 1.609344; p.vel *= 1.609344; p.foot *= 1.609344 }
      pos = p; liveOk = true; posErr = ''; fails = 0
      if (Date.now() - lastSave > 30e3) { lastSave = Date.now(); savePrefs() }
      if (Date.now() - overAt > 30e3) lookupOver()
      if (landState === 'error' && Date.now() - landAt > 60e3) loadLand()
    } catch (e) {
      fails++
      posErr = e && e.message ? e.message : 'Network error.'
    }
    polling = false
    if (!alive) return
    paintAll()
    if (!ctx.paused) pollT = setTimeout(poll, fails ? Math.min(30e3, POLL * 2 ** fails) : POLL)
  }
  async function lookupOver() {
    if (!pos) return
    overAt = Date.now()
    try {
      const d = await getJSON(`${COORD}${pos.lat.toFixed(2)},${pos.lon.toFixed(2)}`, 30, 8000)
      over = { cc: d.country_code || '??', tz: d.timezone_id || '' }
      if (alive) { paintOver(); paintFacts(); drawMap() }
    } catch { /* the label is a nicety; keep the last one */ }
  }
  let landAt = 0
  async function loadLand() {
    landState = 'loading'; landAt = Date.now()
    try {
      const topo = await getJSON(LAND, 604800, 20000)
      landPath = topoPath(topo)
      landState = 'ok'
    } catch { landState = 'error' }
    if (alive) drawMap()
  }
  function topoPath(topo) {
    const tf = topo.transform, arcs = topo.arcs
    const obj = topo.objects && (topo.objects.land || Object.values(topo.objects)[0])
    if (!Array.isArray(arcs) || !obj) throw new Error('Unreadable map outline.')
    const dec = arcs.map((a) => {
      let x = 0, y = 0
      return a.map((pt) => { if (tf) { x += pt[0]; y += pt[1]; return [x * tf.scale[0] + tf.translate[0], y * tf.scale[1] + tf.translate[1]] } return pt })
    })
    const ring = (ids) => { const out = []; for (const i of ids) { const a = i < 0 ? dec[~i].slice().reverse() : dec[i]; out.push(...(out.length ? a.slice(1) : a)) } return out }
    const path = new Path2D()
    const addPoly = (poly) => { for (const r of poly) { const pts = ring(r); pts.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y))); path.closePath() } }
    const geoms = obj.type === 'GeometryCollection' ? obj.geometries : [obj]
    for (const gm of geoms) { if (gm.type === 'Polygon') addPoly(gm.arcs); else if (gm.type === 'MultiPolygon') gm.arcs.forEach(addPoly) }
    return path
  }
  let libP = null
  async function loadOrbit(force) {
    orbitState = 'loading'
    try {
      if (!libP || force) libP = import(SATJS)
      const [lib, d] = await Promise.all([libP, getJSON(SAT + '/tles', force ? 60 : 3600, 12000).catch((e) => { if (tle) return null; throw e })])
      S = lib
      if (d) {
        if (!d.line1 || !d.line2) throw new Error('The orbital elements came back empty.')
        tle = { l1: d.line1, l2: d.line2, at: num(d.tle_timestamp) || 0 }
      }
      satrec = S.twoline2satrec(tle.l1, tle.l2)
      if (!satrec || satrec.error) throw new Error('The orbital elements couldn’t be read.')
      orbitState = 'ok'; orbitErr = ''
      savePrefs()
    } catch (e) {
      libP = null
      orbitState = 'error'
      orbitErr = /import|module|fetch/i.test(String(e && e.message)) ? 'The orbit calculator couldn’t load. Check your connection.' : (e && e.message) || 'The orbit data couldn’t be loaded.'
    }
    if (!alive) return
    drawMap(); paintFacts(); paintPasses(); schedulePasses()
  }

  function paintAll() {
    paintLive(); paintWarn(); paintMapState(); drawMap(); paintTele(); paintFacts(); paintOver()
    if (passes && passes.length && Date.now() > passes[0].end) schedulePasses()
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  function startTick() { clearInterval(tickI); tickI = setInterval(() => { if (!alive || ctx.paused) return; paintLive(); tickHero(); if (pos && !fresh()) mk.classList.add('stale') }, 1000) }
  const unPause = ctx.onPause?.(() => { app.classList.add('paused'); clearTimeout(pollT); clearTimeout(passJob); clearInterval(tickI); clearTimers(); flushTweens(); if (raf) { cancelAnimationFrame(raf); raf = 0 } })
  const unResume = ctx.onResume?.(() => { if (!alive) return; app.classList.remove('paused'); startTick(); poll(); schedulePasses() })
  const unTheme = ctx.onThemeChange?.(() => { applyTheme(); nightCv = null; drawMap() })
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (Math.round(mapc.clientWidth) !== W) drawMap() }) : null
  ro && ro.observe(mapc)
  ctx.onCleanup(() => {
    alive = false
    clearTimeout(pollT); clearInterval(tickI); clearTimeout(passJob); clearTimeout(toastT); clearTimeout(searchT); clearTimers()
    if (raf) cancelAnimationFrame(raf)
    ro && ro.disconnect()
    try { unPause && unPause(); unResume && unResume(); unTheme && unTheme() } catch {}
  })

  // First paint: last-known state (if any) before any await.
  paintSegs(); paintLive(); paintMapState(); paintCity(); paintPasses(); drawMap(); paintTele(); paintFacts()
  startTick()
  loadLand()
  const placesP = loadPlaces().then(() => { if (!alive) return; paintWarn(); paintPasses(); schedulePasses(); drawMap() })
  poll()
  loadOrbit(false)
  await placesP
}
