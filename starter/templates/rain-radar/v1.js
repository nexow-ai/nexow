// nexow:mobile-ready
// Rain Radar — an animated precipitation radar around your places.
// Radar: RainViewer public weather maps (keyless) — the frame list from
//   https://api.rainviewer.com/public/weather-maps.json via ctx.data.http, the 512 px radar
//   tiles (native up to zoom 7, upscaled past it) drawn on our own canvas through ctx.image().
// Basemap: ctx.map.tileUrl('dataviz') — tokens substituted per tile and drawn on the same canvas.
// "Next 2 hours" at each place: Open-Meteo 15-minute precipitation (keyless), one request for
//   every saved place. City search: Open-Meteo geocoder.
// Storage: one ctx.store key per place (`place:<id>` → { id, name, admin, country, lat, lon,
//   at, example }) and `meta` → { seeded }. UI prefs in ctx.state: sel, z, units, op.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'rr'
  root.innerHTML = ''

  // ── Constants & helpers ───────────────────────────────────────────────────
  const LOC = 'en-US'
  const RV = 'https://api.rainviewer.com/public/weather-maps.json'
  const FC = 'https://api.open-meteo.com/v1/forecast'
  const GEO = 'https://geocoding-api.open-meteo.com/v1/search'
  const MAX_PLACES = 12
  const ZMIN = 3, ZMAX = 10, RZMAX = 7 // RainViewer serves radar up to zoom 7 (512 px tiles)
  const WET = 0.05 // mm per 15 min — below this a slot counts as dry
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const tzOk = (tz) => { try { new Intl.DateTimeFormat(LOC, { timeZone: tz }); return true } catch { return false } }
  const fmtCache = new Map()
  const clock = (ms, tz) => {
    const k = tz || ''
    if (!fmtCache.has(k)) fmtCache.set(k, new Intl.DateTimeFormat(LOC, tz && tzOk(tz) ? { hour: 'numeric', minute: '2-digit', timeZone: tz } : { hour: 'numeric', minute: '2-digit' }))
    return fmtCache.get(k).format(new Date(ms))
  }
  const ago = (ms) => {
    const m = Math.max(0, Math.round((Date.now() - ms) / 60000))
    if (m < 1) return 'just now'
    if (m < 60) return `${m} min ago`
    const h = Math.floor(m / 60)
    return `${h} h ${m % 60 ? (m % 60) + ' min ' : ''}ago`
  }
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
    pause: '<rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    target: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    drop: '<path d="M12 3.5s-6 6.6-6 11a6 6 0 0 0 12 0c0-4.4-6-11-6-11z"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l6.4-6.4"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>'
  }
  // RainViewer "Universal Blue" scale, sampled from its tiles (drizzle → extreme).
  const LEGEND = ['#d9cfb2', '#88ddee', '#36bae5', '#0091ca', '#0070a3', '#004768', '#ffee00', '#ffaa00', '#ff4400', '#c10000', '#ffaaff']
  const barColor = (mm15) => { const h = mm15 * 4; return h < 0.5 ? '#88ddee' : h < 2.5 ? '#36bae5' : h < 7.6 ? '#0070a3' : h < 20 ? '#ffc500' : h < 50 ? '#ff7a00' : '#e0245e' }
  const WMO = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Showers', 81: 'Showers', 82: 'Violent showers', 85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail' }
  const isSnow = (c) => [71, 73, 75, 77, 85, 86].includes(c)
  // Sample cities (coordinates as returned by the Open-Meteo geocoder): real live data,
  // flagged `example` and removable in one tap.
  const EXAMPLES = [
    { id: '2643743', name: 'London', admin: 'England', country: 'United Kingdom', lat: 51.50853, lon: -0.12574 },
    { id: '5809844', name: 'Seattle', admin: 'Washington', country: 'United States', lat: 47.60621, lon: -122.33207 },
    { id: '3161732', name: 'Bergen', admin: 'Vestland', country: 'Norway', lat: 60.39299, lon: 5.32415 },
    { id: '4164138', name: 'Miami', admin: 'Florida', country: 'United States', lat: 25.77427, lon: -80.19366 },
    { id: '1850147', name: 'Tokyo', admin: 'Tokyo', country: 'Japan', lat: 35.6895, lon: 139.69171 },
    { id: '1880252', name: 'Singapore', admin: '', country: 'Singapore', lat: 1.28967, lon: 103.85007 },
    { id: '1701668', name: 'Manila', admin: 'National Capital Region', country: 'Philippines', lat: 14.6042, lon: 120.9822 },
    { id: '6173331', name: 'Vancouver', admin: 'British Columbia', country: 'Canada', lat: 49.24966, lon: -123.11934 }
  ]

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  const usDefault = (() => { try { return /^en-US/i.test(navigator.language || '') } catch { return true } })()
  let units = st.units === 'metric' || st.units === 'us' ? st.units : usDefault ? 'us' : 'metric'
  let selId = typeof st.sel === 'string' ? st.sel : null
  let zoom = clamp(Math.round(num(st.z) ?? 7), ZMIN, ZMAX)
  let places = []
  let storeErr = ''
  let autoPick = false, autoPickedId = null
  let alive = true
  // radar
  let host = '', frames = [], radarState = 'loading', radarErr = '', radarAt = 0
  let fi = 0, fElapsed = 0, playing = false, wantPlay = !reduced, lastT = 0
  // forecast per place id: { tz, off, cur, m15: { t: [ms], p: [mm] } }
  let fc = {}, fcState = 'loading', fcErr = '', fcAt = 0, fcSeq = 0
  // view (world pixel coords at zoom `zoom`, 256 px tiles)
  let wx = 0, wy = 0, homeX = 0, homeY = 0, zs = 1, zTween = null
  let cw = 0, ch = 0, dpr = 1, darkNow = !!ctx.theme?.dark
  let viewReady = false, tilesBusy = false // radar tiles wait until the place is settled
  const savePrefs = () => { try { ctx.setState({ sel: selId, z: zoom, units }) } catch {} }
  const selPlace = () => places.find((p) => p.id === selId) || null

  // ── Styles ────────────────────────────────────────────────────────────────
  const P = '#root.rr #rr-app'
  const style = document.createElement('style')
  style.textContent = `
#root.rr{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.rr>#rr-app{overflow:hidden!important;min-height:0}
#root.rr *{max-width:none!important;overflow-wrap:normal}
#root.rr canvas,#root.rr svg{max-height:none!important}
#root.rr button{min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal}
#rr-app{--acc:#6a4cff;--accTx:#5b3df0;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#rr-app.light{--page:color-mix(in srgb,var(--tbg) 91%,#d9d2ff);--card:var(--tbg);--glass:color-mix(in srgb,var(--tbg) 80%,transparent);--line:transparent;--gl:rgba(255,255,255,.7);--shadow:0 1px 2px rgba(40,20,120,.06),0 12px 30px -14px rgba(40,20,120,.28);--soft:color-mix(in srgb,var(--tx) 6%,transparent);--mapbg:#e9e7ef}
#rr-app.dark{--acc:#8b74ff;--accTx:#b1a2ff;--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 90%,#a99bff);--glass:color-mix(in srgb,var(--tbg) 66%,transparent);--line:rgba(255,255,255,.08);--gl:rgba(255,255,255,.1);--shadow:none;--soft:rgba(255,255,255,.08);--mapbg:#16151c}
${P} .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
${P} button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
${P} button:active{transform:scale(.95)}
/* stage */
${P} .stage{position:relative;flex:0 0 auto;height:clamp(280px,56%,540px);overflow:hidden;border-radius:0 0 30px 30px;background:var(--mapbg);isolation:isolate}
${P}.compact .stage{flex:1 1 auto;height:auto;border-radius:0}
${P}.compact .panel{display:none}
${P} canvas.map{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:grab}
${P} .fadeT,${P} .fadeB{position:absolute;left:0;right:0;pointer-events:none;z-index:1}
${P} .fadeT{top:0;height:96px;background:linear-gradient(to bottom,color-mix(in srgb,var(--mapbg) 70%,transparent),transparent)}
${P} .fadeB{bottom:0;height:110px;background:linear-gradient(to top,color-mix(in srgb,var(--mapbg) 70%,transparent),transparent)}
${P} .glass{background:var(--glass);-webkit-backdrop-filter:blur(16px) saturate(1.5);backdrop-filter:blur(16px) saturate(1.5);border:1px solid var(--gl);box-shadow:0 6px 22px -10px rgba(20,10,60,.4)}
${P} .top{position:absolute;z-index:3;left:12px;right:12px;top:max(12px,env(safe-area-inset-top));display:flex;align-items:flex-start;gap:8px;pointer-events:none}
${P} .where{pointer-events:auto;display:flex;align-items:center;gap:10px;min-height:54px;padding:6px 14px 6px 7px;border-radius:20px;text-align:left;min-width:0;max-width:calc(100% - 56px)!important}
${P} .where .pc{width:40px;height:40px;flex:0 0 40px;border-radius:14px;display:grid;place-items:center;color:#fff;background:linear-gradient(140deg,var(--acc),#3f8cff);box-shadow:0 5px 14px -5px color-mix(in srgb,var(--acc) 80%,transparent)}
${P} .where .wt{min-width:0}
${P} .where b{display:flex;align-items:center;gap:3px;font-size:18px;font-weight:800;letter-spacing:-.02em;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .where b .nm{overflow:hidden;text-overflow:ellipsis}
${P} .where b svg{opacity:.45;flex:0 0 auto}
${P} .where .sub{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:650;margin-top:2px;white-space:nowrap;overflow:hidden}
${P} .tag{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;font-size:10.5px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--accTx);background:color-mix(in srgb,var(--acc) 15%,transparent);white-space:nowrap}
${P} .dot{width:7px;height:7px;flex:0 0 7px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 3px rgba(34,197,94,.2)}
${P} .dot.old{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.22)}
${P} .dot.wait{background:color-mix(in srgb,var(--tx) 30%,transparent);box-shadow:none}
${P} .zoomer{position:absolute;z-index:3;right:12px;top:calc(max(12px,env(safe-area-inset-top)) + 66px);display:flex;flex-direction:column;border-radius:16px;overflow:hidden}
${P} .zoomer button{width:44px;height:44px;min-height:44px;display:grid;place-items:center;color:var(--tx)}
${P} .zoomer button+button{border-top:1px solid var(--soft)}
${P} .zoomer button:disabled{opacity:.3}
${P} .zoomer .rc{color:var(--accTx)}
${P} .zoomer .rc[hidden]{display:none}
${P}.short .zoomer{display:none}
${P} .credit{position:absolute;z-index:2;left:16px;right:16px;bottom:88px;font-size:9.5px;font-weight:650;color:color-mix(in srgb,var(--tx) 66%,transparent);text-shadow:0 0 2px var(--mapbg),0 0 5px var(--mapbg),0 0 9px var(--mapbg);pointer-events:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right}
/* dock */
${P} .dock{position:absolute;z-index:3;left:12px;right:12px;bottom:12px;display:flex;align-items:center;gap:10px;padding:8px 14px 8px 8px;border-radius:22px;min-height:64px}
${P} .pp{width:48px;height:48px;min-height:48px;flex:0 0 48px;border-radius:16px;display:grid;place-items:center;color:#fff;background:linear-gradient(140deg,var(--acc),#3f8cff);box-shadow:0 6px 16px -6px color-mix(in srgb,var(--acc) 85%,transparent)}
${P} .pp:disabled{opacity:.5}
${P} .tm{flex:0 0 auto;min-width:76px}
${P} .tm b{display:block;font-size:20px;font-weight:800;letter-spacing:-.03em;line-height:1.05;white-space:nowrap}
${P} .tm span{display:block;font-size:11.5px;font-weight:700;margin-top:3px;white-space:nowrap}
${P} .tm span.now{color:var(--accTx)}
${P} .track{flex:1;min-width:0;position:relative;height:48px;touch-action:none;cursor:pointer}
${P} .ticks{position:absolute;left:0;right:0;top:8px;height:22px;display:flex;align-items:flex-end;justify-content:space-between}
${P} .ticks i{display:block;width:3px;height:12px;border-radius:2px;background:color-mix(in srgb,var(--tx) 22%,transparent);transition:height .18s,background .18s,opacity .3s}
${P} .ticks i.pend{opacity:.35}
${P} .ticks i.on{background:color-mix(in srgb,var(--acc) 55%,transparent)}
${P} .ticks i.cur{height:22px;width:4px;background:var(--acc);box-shadow:0 0 0 3px color-mix(in srgb,var(--acc) 22%,transparent)}
${P} .tlab{position:absolute;left:0;right:0;bottom:2px;display:flex;justify-content:space-between;font-size:10px;font-weight:700;color:color-mix(in srgb,var(--tx) 50%,transparent)}
/* stage messages */
${P} .msg{position:absolute;z-index:4;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;pointer-events:none}
${P} .msg>*{pointer-events:auto}
${P} .msg .card{border-radius:24px;padding:20px 20px 18px;max-width:320px!important;width:100%}
${P} .msg h3{margin:10px 0 6px;font-size:18px;font-weight:800;letter-spacing:-.01em;text-wrap:balance}
${P} .msg p{text-wrap:pretty}
${P} .msg p{margin:0 0 14px;font-size:14px;line-height:1.45}
${P} .ring{width:52px;height:52px;border-radius:18px;margin:0 auto;display:grid;place-items:center;color:var(--accTx);background:color-mix(in srgb,var(--acc) 15%,transparent)}
${P} .sweep{width:64px;height:64px;border-radius:50%;margin:0 auto;position:relative;background:radial-gradient(circle,transparent 30%,color-mix(in srgb,var(--acc) 12%,transparent) 31%,transparent 33%,transparent 62%,color-mix(in srgb,var(--acc) 12%,transparent) 63%,transparent 65%);border:2px solid color-mix(in srgb,var(--acc) 30%,transparent)}
${P} .sweep::after{content:"";position:absolute;inset:0;border-radius:50%;background:conic-gradient(from 0deg,color-mix(in srgb,var(--acc) 55%,transparent),transparent 28%);animation:rr-spin 1.4s linear infinite}
${P} .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:0 20px;border-radius:15px;font-size:15px;font-weight:750;background:var(--acc);color:#fff;white-space:nowrap}
${P} .btn.sec{background:color-mix(in srgb,var(--acc) 14%,transparent);color:var(--accTx)}
${P} .btn.sm{min-height:36px;padding:0 14px;border-radius:12px;font-size:13.5px}
${P} .tries{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;margin-top:14px}
${P} .tries span{flex:1 0 100%;font-size:12.5px;font-weight:650}
${P} .tries button{min-height:36px;padding:0 14px;border-radius:999px;font-size:13.5px;font-weight:700;background:var(--soft);white-space:nowrap}
${P} .chipmsg{position:absolute;z-index:4;left:50%;top:calc(max(12px,env(safe-area-inset-top)) + 66px);transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:6px 6px 6px 12px;border-radius:999px;font-size:12.5px;font-weight:700;white-space:nowrap}
${P} .chipmsg button{min-height:30px;padding:0 10px;border-radius:999px;background:var(--soft);font-size:12.5px;font-weight:750;color:var(--accTx)}
/* panel */
${P} .panel{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:14px 16px max(24px,env(safe-area-inset-bottom))}
${P} .cardp{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:24px;padding:16px;margin-bottom:12px;animation:rr-in .45s cubic-bezier(.2,.9,.25,1) both}
${P} .cardp:nth-child(2){animation-delay:.05s}${P} .cardp:nth-child(3){animation-delay:.1s}
${P} .kick{display:flex;align-items:center;gap:8px;font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}
${P} .kick .sp{flex:1}
${P} .kick .wx{letter-spacing:0;text-transform:none;font-size:13px;font-weight:700;display:flex;align-items:center;gap:5px;white-space:nowrap}
${P} .head{margin:8px 0 4px;font-size:23px;font-weight:850;letter-spacing:-.03em;line-height:1.15}
${P} .head em{font-style:normal;color:var(--accTx);white-space:nowrap}
${P} .lede{font-size:13.5px;line-height:1.45;margin:0}
${P} .bars{position:relative;display:flex;align-items:flex-end;gap:4px;height:92px;margin-top:16px;padding-top:14px}
${P} .bars .b{flex:1;min-width:0;height:100%;display:flex;align-items:flex-end;position:relative}
${P} .bars .b i{display:block;width:100%;border-radius:6px 6px 3px 3px;min-height:4px;background:color-mix(in srgb,var(--tx) 10%,transparent);transform-origin:bottom;animation:rr-grow .5s cubic-bezier(.2,.9,.25,1) both}
${P} .bars .b.past i{opacity:.45}
${P} .bars .b.nowb::before{content:"";position:absolute;left:-2px;top:-14px;bottom:-4px;width:2px;border-radius:1px;background:var(--acc)}
${P} .bars .b.nowb::after{content:"Now";position:absolute;left:4px;top:-16px;font-size:10.5px;font-weight:800;color:var(--accTx)}
${P} .axis{position:relative;height:16px;margin-top:6px;font-size:11px;font-weight:650}
${P} .axis span{position:absolute;top:0;white-space:nowrap}
${P} .axis span.c{transform:translateX(-50%)}${P} .axis span.r{transform:translateX(-100%)}
${P} .dryl{position:absolute;right:2px;bottom:22px;text-align:right;font-size:13px;font-weight:700}
${P} .skl{border-radius:10px;background:linear-gradient(90deg,var(--soft) 25%,color-mix(in srgb,var(--tx) 11%,transparent) 50%,var(--soft) 75%);background-size:300% 100%;animation:rr-sh 1.3s linear infinite}
${P} .samp{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 10px 10px 12px;border-radius:16px;background:color-mix(in srgb,var(--acc) 9%,transparent)}
${P} .samp p{flex:1;margin:0;font-size:12.5px;line-height:1.35;font-weight:600}
${P} .places{display:flex;gap:10px;overflow-x:auto;margin:12px -16px 0;padding:2px 16px 6px;scroll-snap-type:x proximity;scrollbar-width:none}
${P} .places::-webkit-scrollbar{display:none}
${P} .pl{flex:0 0 132px;scroll-snap-align:start;text-align:left;padding:12px;border-radius:18px;background:var(--soft);border:2px solid transparent;min-height:96px;display:flex;flex-direction:column;gap:2px}
${P} .pl.sel{border-color:var(--acc);background:color-mix(in srgb,var(--acc) 10%,transparent)}
${P} .pl b{font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-.01em}
${P} .pl .st{display:flex;align-items:center;gap:5px;font-size:12.5px;font-weight:700;white-space:nowrap}
${P} .pl .st.wet{color:#0a8fd0}${P}.dark .pl .st.wet{color:#5cc8f2}
${P} .pl .tp{margin-top:auto;font-size:22px;font-weight:800;letter-spacing:-.03em;display:flex;align-items:flex-end;justify-content:space-between}
${P} .pl.add{align-items:center;justify-content:center;color:var(--accTx);font-weight:750;font-size:14px;gap:6px;border:2px dashed color-mix(in srgb,var(--acc) 35%,transparent);background:none}
${P} .lgbar{height:12px;border-radius:6px;margin:14px 0 6px;background:linear-gradient(90deg,${LEGEND.join(',')})}
${P} .lglab{display:flex;justify-content:space-between;font-size:11.5px;font-weight:700}
${P} .tips{margin:14px 0 0;padding:0;list-style:none;display:grid;gap:9px}
${P} .tips li{display:flex;gap:10px;font-size:13px;line-height:1.4}
${P} .tips li svg{flex:0 0 auto;color:var(--accTx);margin-top:1px}
${P} .seg{display:inline-flex;padding:3px;border-radius:13px;background:var(--soft)}
${P} .seg button{min-height:34px;padding:0 12px;border-radius:10px;font-size:13px;font-weight:750;white-space:nowrap}
${P} .seg button.on{background:var(--card);box-shadow:0 1px 4px rgba(0,0,0,.12);color:var(--accTx)}
${P} .foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:4px 2px 0;flex-wrap:wrap}
${P} .foot p{margin:0;font-size:11.5px;line-height:1.45;flex:1 1 180px}
${P} .link{min-height:36px;font-size:13px;font-weight:750;color:var(--accTx);padding:0 4px}
/* sheet */
${P} .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
${P} .scrim{position:absolute;inset:0;background:rgba(14,8,40,.42);opacity:0;transition:opacity .28s}
${P} .sheet{position:relative;width:100%;max-height:88%!important;display:flex;flex-direction:column;background:var(--card);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -12px 40px rgba(0,0,0,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
${P} .layer.open .scrim{opacity:1}
${P} .layer.open .sheet{transform:translateY(0)}
${P} .sheet.drag{transition:none}
${P} .grab{display:flex;justify-content:center;padding:9px 0 3px;touch-action:none}
${P} .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
${P} .shh{display:flex;align-items:center;gap:8px;padding:4px 10px 8px 20px;touch-action:none}
${P} .shh h2{flex:1;margin:0;font-size:21px;font-weight:850;letter-spacing:-.02em}
${P} .ib{width:44px;height:44px;min-height:44px;border-radius:14px;display:grid;place-items:center}
${P} .ib:active{background:var(--soft)}
${P} .sbody{overflow:auto;overscroll-behavior:contain;padding:0 16px 8px}
${P} .field{display:flex;align-items:center;gap:8px;padding:0 12px;border-radius:16px;background:var(--soft);min-height:50px}
${P} .field svg{flex:0 0 auto;opacity:.55}
${P} .field input{flex:1;min-width:0;border:0;background:none;outline:none;color:var(--tx);font:inherit;font-size:16px;min-height:48px;padding:0}
${P} .lst{margin:10px 0 0;display:flex;flex-direction:column}
${P} .row{display:flex;align-items:center;gap:12px;min-height:56px;padding:6px 4px 6px 8px;border-radius:16px;text-align:left;width:100%}
${P} .row:active{background:var(--soft)}
${P} .srow{display:flex;align-items:center;gap:2px}
${P} .srow .row{flex:1;min-width:0}
${P} .row .ic{width:36px;height:36px;flex:0 0 36px;border-radius:12px;display:grid;place-items:center;background:var(--soft);color:var(--accTx)}
${P} .row .tx{flex:1;min-width:0}
${P} .row .tx b{display:block;font-size:15.5px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .row .tx b .tag{vertical-align:2px;margin-left:4px}
${P} .row .tx>span{display:block;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
${P} .sect{font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;margin:16px 8px 4px}
${P} .note{font-size:13.5px;padding:14px 8px;line-height:1.45}
${P} .toast{position:absolute;z-index:30;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));display:flex;align-items:center;gap:12px;padding:8px 8px 8px 16px;border-radius:18px;background:#1d1838;color:#fff;font-size:14px;font-weight:650;box-shadow:0 12px 30px rgba(0,0,0,.3);transform:translateY(140%);transition:transform .3s cubic-bezier(.2,.9,.25,1)}
${P} .toast.show{transform:translateY(0)}
${P} .toast span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .toast button{min-height:40px;padding:0 14px;border-radius:12px;font-weight:800;color:#c4b8ff;background:rgba(255,255,255,.08)}
@keyframes rr-spin{to{transform:rotate(360deg)}}
@keyframes rr-sh{from{background-position:100% 0}to{background-position:-200% 0}}
@keyframes rr-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes rr-grow{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@media (prefers-reduced-motion:reduce){#rr-app *,#rr-app *::after{animation:none!important;transition:none!important}}
`
  root.appendChild(style)

  // ── DOM ───────────────────────────────────────────────────────────────────
  const app = document.createElement('div')
  app.id = 'rr-app'
  app.innerHTML = `
<div class="stage">
  <canvas class="map" aria-label="Precipitation radar map" role="img"></canvas>
  <div class="fadeT"></div><div class="fadeB"></div>
  <div class="top"><button class="where glass" data-act="places" aria-label="Choose place">
    <span class="pc">${svg(I.pin, 20, 2.2)}</span>
    <span class="wt"><b><span class="nm">Rain Radar</span>${svg(I.chev, 16, 2.6)}</b><span class="sub"><i class="dot wait"></i><span class="subt mut">Tuning in…</span></span></span>
  </button></div>
  <div class="zoomer glass">
    <button data-act="zin" aria-label="Zoom in">${svg(I.plus, 20, 2.4)}</button>
    <button data-act="zout" aria-label="Zoom out">${svg(I.minus, 20, 2.4)}</button>
    <button data-act="home" class="rc" aria-label="Back to place" hidden>${svg(I.target, 20, 2)}</button>
  </div>
  <div class="credit"></div>
  <div class="dock glass">
    <button class="pp" data-act="play" aria-label="Play">${svg(I.play, 22)}</button>
    <div class="tm"><b>--:--</b><span class="mut">Radar</span></div>
    <div class="track" role="slider" aria-label="Radar time" tabindex="0"><div class="ticks"></div><div class="tlab"><span>−2 h</span><span>−1 h</span><span>Now</span></div></div>
  </div>
  <div class="msgs"></div>
</div>
<div class="panel"></div>`
  root.appendChild(app)
  const $ = (s) => app.querySelector(s)
  const stage = $('.stage'), cvs = $('canvas.map'), g = cvs.getContext('2d')
  const panel = $('.panel'), msgs = $('.msgs'), ticksEl = $('.ticks'), track = $('.track')

  function applyTheme() {
    const t = ctx.theme || {}
    const c = t.colors || {}
    darkNow = !!t.dark
    app.classList.toggle('dark', darkNow)
    app.classList.toggle('light', !darkNow)
    app.style.setProperty('--tbg', c.background || (darkNow ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (darkNow ? '#e5e5e5' : '#171717'))
  }
  applyTheme()

  // ── Store ─────────────────────────────────────────────────────────────────
  const sortPlaces = () => places.sort((a, b) => (a.at || 0) - (b.at || 0))
  async function loadStore() {
    storeErr = ''
    let rows
    try { rows = await ctx.store.list() } catch (e) { storeErr = e?.message || 'Could not load your places.'; rows = null }
    if (!rows) { if (!places.length) { places = EXAMPLES.map((p, i) => ({ ...p, at: i, example: true })); autoPick = !selId } return }
    const meta = rows.find((r) => r.key === 'meta')?.value
    places = rows.filter((r) => r.key.startsWith('place:') && r.value && num(r.value.lat) != null && num(r.value.lon) != null).map((r) => r.value)
    if (!meta?.seeded && !places.length) {
      places = EXAMPLES.map((p, i) => ({ ...p, at: Date.now() + i, example: true }))
      autoPick = true
      try { await Promise.all([...places.map((p) => ctx.store.put('place:' + p.id, p)), ctx.store.put('meta', { seeded: true })]) } catch (e) { storeErr = e?.message || 'Could not save the sample cities.' }
    }
    sortPlaces()
  }
  const putPlace = (p) => ctx.store.put('place:' + p.id, p).catch(() => toast('Couldn’t save — check your connection'))
  const delPlace = (p) => ctx.store.delete('place:' + p.id).catch(() => toast('Couldn’t remove — check your connection'))

  // ── Network ───────────────────────────────────────────────────────────────
  async function getJson(url, cacheSeconds) {
    const r = await ctx.data.http({ url, cacheSeconds })
    if (!r || r.status < 200 || r.status >= 300) throw new Error(r?.status ? `The service answered ${r.status}.` : 'No response from the service.')
    let d = r.data
    if (d == null && r.text) { try { d = JSON.parse(r.text) } catch {} }
    if (d == null) throw new Error('The service sent an unreadable answer.')
    return d
  }
  async function loadRadar(silent) {
    if (!silent) { radarState = frames.length ? 'ok' : 'loading'; renderMsgs() }
    try {
      const d = await getJson(RV, 120)
      const past = Array.isArray(d?.radar?.past) ? d.radar.past : []
      const list = past.filter((f) => f && num(f.time) && typeof f.path === 'string').map((f) => ({ t: f.time * 1000, path: f.path }))
      if (!d.host || !list.length) throw new Error('RainViewer has no radar frames right now.')
      const wasLast = !frames.length || fi >= frames.length - 1
      host = String(d.host)
      frames = list.slice(-13)
      fi = wasLast ? frames.length - 1 : clamp(fi, 0, frames.length - 1)
      fElapsed = 0
      if (wantPlay && !playing) setPlaying(true)
      radarAt = Date.now(); radarState = 'ok'; radarErr = ''
      preload()
    } catch (e) {
      radarErr = e?.message || 'Radar unavailable.'
      radarState = frames.length ? 'stale' : 'error'
    }
    renderTicks(); renderTop(); renderMsgs(); requestDraw()
  }
  async function loadForecast() {
    const seq = ++fcSeq
    const list = places.slice(0, MAX_PLACES)
    if (!list.length) { fcState = 'ok'; renderPanel(); return }
    if (!Object.keys(fc).length) { fcState = 'loading'; renderPanel() }
    const q = `latitude=${list.map((p) => p.lat.toFixed(4)).join(',')}&longitude=${list.map((p) => p.lon.toFixed(4)).join(',')}` +
      '&current=precipitation,weather_code,temperature_2m,is_day&minutely_15=precipitation&past_minutely_15=4&forecast_minutely_15=8&timezone=auto'
    try {
      let d = await getJson(`${FC}?${q}`, 300)
      if (seq !== fcSeq) return
      if (!Array.isArray(d)) d = [d]
      const next = {}
      list.forEach((p, i) => {
        const r = d[i]
        if (!r || r.error) return
        const off = num(r.utc_offset_seconds) ?? 0
        const toMs = (s) => { const m = /^(\d+)-(\d+)-(\d+)T(\d+):(\d+)/.exec(s || ''); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) - off * 1000 : null }
        const ts = (r.minutely_15?.time || []).map(toMs)
        const ps = (r.minutely_15?.precipitation || []).map((v) => num(v) ?? 0)
        const m15 = { t: [], p: [] }
        ts.forEach((t, j) => { if (t != null) { m15.t.push(t); m15.p.push(ps[j] ?? 0) } })
        next[p.id] = { tz: typeof r.timezone === 'string' ? r.timezone : '', off, m15,
          cur: { p: num(r.current?.precipitation) ?? 0, code: num(r.current?.weather_code), temp: num(r.current?.temperature_2m), day: r.current?.is_day !== 0 } }
      })
      fc = next; fcAt = Date.now(); fcState = 'ok'; fcErr = ''
      if (autoPick) {
        autoPick = false
        const score = (id) => { const f = fc[id]; if (!f) return -1; const o = outlook(f); return f.cur.p * 2 + o.next.reduce((s, v) => s + v, 0) }
        const best = places.filter((p) => p.example).sort((a, b) => score(b.id) - score(a.id))[0]
        if (best) { autoPickedId = score(best.id) > 0 ? best.id : null; if (best.id !== selId) select(best.id, true) }
      }
    } catch (e) {
      if (seq !== fcSeq) return
      fcErr = e?.message || 'Forecast unavailable.'
      fcState = Object.keys(fc).length ? 'stale' : 'error'
    }
    renderPanel(); renderTop()
  }

  // Precipitation outlook for one place from its 15-minute series.
  function outlook(f) {
    const { t, p } = f.m15
    const now = Date.now()
    let ni = -1
    for (let i = 0; i < t.length; i++) if (t[i] <= now) ni = i
    if (ni < 0) ni = 0
    const next = p.slice(ni, ni + 8)
    const wet = (v) => v >= WET
    const snow = isSnow(f.cur.code)
    const noun = snow ? 'snow' : 'rain'
    const maxH = Math.max(0, ...next) * 4
    const adj = maxH < 2.5 ? 'Light' : maxH < 7.6 ? 'Moderate' : maxH < 50 ? 'Heavy' : 'Torrential'
    const total = next.reduce((s, v) => s + v, 0)
    const few = maxH < 0.5 // spotty: a few drops, not "rain"
    const bits = snow ? 'A few flakes' : 'A few drops'
    const wetNow = wet(p[ni] ?? 0) || f.cur.p >= 0.1
    const tz = f.tz
    let head, kind
    if (wetNow) {
      let j = -1
      for (let i = ni + 1; i < Math.min(t.length, ni + 9); i++) if (!wet(p[i]) && (i + 1 >= t.length || !wet(p[i + 1]))) { j = i; break }
      kind = 'wet'
      head = few
        ? (j < 0 ? `${bits} on and off for the next <em>2&nbsp;hours</em>` : `${bits} now, clearing around <em>${clock(t[j], tz)}</em>`)
        : (j < 0 ? `${adj} ${noun} for the next <em>2&nbsp;hours</em>` : `${adj} ${noun} now, easing around <em>${clock(t[j], tz)}</em>`)
    } else {
      let j = -1
      for (let i = ni + 1; i < Math.min(t.length, ni + 9); i++) if (wet(p[i])) { j = i; break }
      if (j < 0) { kind = 'dry'; head = `No ${noun} expected for the next <em>2&nbsp;hours</em>` } else {
        kind = 'soon'
        const mins = Math.max(5, Math.round((t[j] - now) / 300000) * 5)
        head = few ? `${bits} possible in <em>${mins} min</em>` : `${adj} ${noun} likely in <em>${mins} min</em>`
      }
    }
    let lastWet = -1
    for (let i = 0; i < ni; i++) if (wet(p[i])) lastWet = i
    const lede = kind === 'dry'
      ? (lastWet >= 0 ? `It stopped around ${clock(t[lastWet] + 900000, tz)}. Dry on the 15-minute forecast.` : 'Dry on the 15-minute forecast. Watch the radar for anything drifting in.')
      : `${total < 0.25 ? 'Only a trace' : `About ${fmtPrecip(total)}`} expected by ${clock((t[Math.min(t.length - 1, ni + 7)] ?? now) + 900000, tz)}.`
    return { head, lede, kind, ni, next }
  }
  const fmtPrecip = (mm) => units === 'us' ? `${(mm / 25.4 < 0.01 && mm > 0 ? '<0.01' : (mm / 25.4).toFixed(2))} in` : `${mm < 0.1 && mm > 0 ? '<0.1' : mm.toFixed(1)} mm`
  const fmtTemp = (c) => c == null ? '–' : `${Math.round(units === 'us' ? c * 9 / 5 + 32 : c)}°`
  const placeStatus = (f) => {
    if (!f) return { t: '—', wet: false }
    const o = outlook(f)
    const snow = isSnow(f.cur.code)
    if (o.kind === 'wet') return { t: snow ? 'Snowing' : 'Raining', wet: true }
    if (o.kind === 'soon') { const m = /(\d+) min/.exec(o.head); return { t: `${snow ? 'Snow' : 'Rain'} in ${m ? m[1] : '?'} min`, wet: true } }
    return { t: 'Dry', wet: false }
  }

  // ── Map math & tiles ──────────────────────────────────────────────────────
  const project = (lat, lon, z) => {
    const s = 256 * 2 ** z
    const sin = Math.sin(clamp(lat, -85, 85) * Math.PI / 180)
    return [(lon + 180) / 360 * s, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s]
  }
  let baseTpl = '', baseAttr = ''
  const readBase = () => {
    try { baseTpl = ctx.map?.tileUrl ? ctx.map.tileUrl('dataviz', { scale: 2 }) : '' } catch { baseTpl = '' }
    try { baseAttr = ctx.map?.attributionFor ? ctx.map.attributionFor('dataviz') : (ctx.map?.attribution || '') } catch { baseAttr = ctx.map?.attribution || '' }
    $('.credit').textContent = `Radar © RainViewer${baseAttr ? ' · ' + String(baseAttr).replace(/<[^>]*>/g, '') : ''}`
  }
  readBase()
  const baseUrl = (z, x, y) => baseTpl ? baseTpl.replace('{z}', z).replace('{x}', x).replace('{y}', y) : ''
  const radarUrl = (f, z, x, y) => ctx.image(`${host}${f.path}/512/${z}/${x}/${y}/2/1_1.png`)
  const imgs = new Map()
  let gen = 0
  function getImg(url) {
    let e = imgs.get(url)
    if (!e) {
      e = { img: null, ok: 0, gen, err: 0 }
      imgs.set(url, e)
      loadInto(e, url)
    } else if (e.ok === -1 && Date.now() - e.err > 30000) loadInto(e, url) // throttled or flaky: try again later
    e.gen = gen
    return e
  }
  function loadInto(e, url) {
    const img = new Image()
    e.img = img; e.ok = 0
    img.decoding = 'async'
    img.onload = () => { if (e.img === img) { e.ok = 1; onTile() } }
    img.onerror = () => { if (e.img === img) { e.ok = -1; e.err = Date.now(); onTile() } }
    img.src = url
  }
  const peek = (url) => imgs.get(url)
  let tileTimer = 0
  function onTile() {
    requestDraw()
    if (!tileTimer) tileTimer = setTimeout(() => { tileTimer = 0; renderTicks(); checkBusy() }, 160)
  }
  function checkBusy() {
    const f = frames[frames.length - 1]
    if (!f || !cw) return
    const tl = visTiles(radarZ(), 512)
    const bad = tl.filter((t) => peek(radarUrl(f, radarZ(), t.x, t.y))?.ok === -1).length
    const busy = tl.length > 0 && bad / tl.length >= 0.5
    if (busy !== tilesBusy) { tilesBusy = busy; renderMsgs() }
  }
  function prune() {
    if (imgs.size < 450) return
    for (const [k, e] of imgs) if (e.gen < gen - 1) { e.img.onload = e.img.onerror = null; imgs.delete(k) }
  }
  // Visible tiles at tile zoom tz for the current view; `base` is the tile's pixel size at its
  // own zoom (256 for the basemap, 512 for radar), so T is its size on screen. Exact bounds,
  // no margin: RainViewer allows ~500 tile requests a minute per client.
  function visTiles(tz, base) {
    const T = base * 2 ** (zoom - tz - (base === 512 ? 1 : 0)), n = 2 ** tz
    const hw = cw / 2 / zs, hh = ch / 2 / zs
    const out = []
    for (let ty = Math.floor((wy - hh) / T); ty <= Math.floor((wy + hh - 0.5) / T); ty++) {
      if (ty < 0 || ty >= n) continue
      for (let tx = Math.floor((wx - hw) / T); tx <= Math.floor((wx + hw - 0.5) / T); tx++) out.push({ x: ((tx % n) + n) % n, y: ty, sx: tx * T - wx + cw / 2, sy: ty * T - wy + ch / 2, T })
    }
    return out
  }
  // One 512 px radar tile at zoom z-1 covers four 256 px tiles at z: a quarter of the requests.
  const radarZ = () => clamp(zoom - 1, 0, RZMAX)
  function frameReady(f) {
    if (!f || !cw) return false
    for (const t of visTiles(radarZ(), 512)) { const e = peek(radarUrl(f, radarZ(), t.x, t.y)); if (!e || e.ok === 0) return false }
    return true
  }
  // Ask for every frame's tiles: the newest first, then the rest back in time.
  function preload() {
    if (!frames.length || !cw || !selPlace() || !viewReady) return
    gen++
    const tz = radarZ(), tl = visTiles(tz, 512)
    for (let k = frames.length - 1; k >= 0; k--) for (const t of tl) getImg(radarUrl(frames[k], tz, t.x, t.y))
    prune()
  }

  // ── Drawing ───────────────────────────────────────────────────────────────
  let raf = 0, needDraw = false, sweepA = 0
  const kick = () => { if (!raf && alive && !ctx.paused) raf = requestAnimationFrame(loop) }
  const requestDraw = () => { needDraw = true; kick() }
  const FRAME_MS = 520, HOLD_MS = 1700, FADE_MS = 240
  function loop(now) {
    raf = 0
    const dt = lastT ? Math.min(100, now - lastT) : 16
    lastT = now
    let moving = false
    if (zTween) {
      const k = clamp((now - zTween.start) / 240, 0, 1)
      zs = zTween.from + (1 - zTween.from) * (1 - (1 - k) ** 3)
      if (k >= 1) { zs = 1; zTween = null } else moving = true
      needDraw = true
    }
    if (playing && frames.length > 1 && radarState !== 'error') {
      moving = true
      fElapsed += dt
      const dur = fi >= frames.length - 1 ? HOLD_MS : FRAME_MS
      if (fElapsed >= dur) {
        fElapsed = 0
        let n = (fi + 1) % frames.length, guard = frames.length
        while (guard-- > 0 && n !== frames.length - 1 && !frameReady(frames[n])) n = (n + 1) % frames.length
        fi = n
        updateDock()
      }
      sweepA = (sweepA + dt / 3200 * Math.PI * 2) % (Math.PI * 2)
      needDraw = true
    }
    if (needDraw) { needDraw = false; draw() }
    if (moving) kick(); else lastT = 0
  }
  function drawTiles(urlFn, tz, base, alpha) {
    g.globalAlpha = alpha
    for (const t of visTiles(tz, base)) {
      const e = getImg(urlFn(tz, t.x, t.y))
      // Round both edges to device pixels: neighbours then share an edge exactly — no hairline
      // gap, and no 1 px overlap that would double the alpha of the translucent radar layer.
      const x0 = Math.round(t.sx * dpr) / dpr, y0 = Math.round(t.sy * dpr) / dpr
      const dw = Math.round((t.sx + t.T) * dpr) / dpr - x0, dh = Math.round((t.sy + t.T) * dpr) / dpr - y0
      if (e.ok === 1) { g.drawImage(e.img, x0, y0, dw, dh); continue }
      // Parent tile fallback while this one loads (no blank squares when zooming).
      if (tz <= 0) continue
      const pe = peek(urlFn(tz - 1, t.x >> 1, t.y >> 1))
      if (pe && pe.ok === 1) {
        const w = pe.img.naturalWidth / 2, h = pe.img.naturalHeight / 2
        g.drawImage(pe.img, (t.x & 1) * w, (t.y & 1) * h, w, h, x0, y0, dw, dh)
      }
    }
    g.globalAlpha = 1
  }
  function niceRing() {
    const p = selPlace()
    if (!p) return null
    const mpp = 156543.034 * Math.cos(p.lat * Math.PI / 180) / 2 ** zoom
    const unitM = units === 'us' ? 1609.344 : 1000
    const want = Math.min(cw, ch) * 0.17
    for (const s of [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000]) { const px = s * unitM / mpp; if (px >= want) return { s, px } }
    return null
  }
  function draw() {
    if (!cw || !ch) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, cw, ch)
    const cs = getComputedStyle(app)
    const acc = cs.getPropertyValue('--acc').trim() || '#6a4cff'
    g.fillStyle = darkNow ? '#16151c' : '#e9e7ef'
    g.fillRect(0, 0, cw, ch)
    const p = selPlace()
    if (!p) return
    g.save()
    g.translate(cw / 2, ch / 2); g.scale(zs, zs); g.translate(-cw / 2, -ch / 2)
    g.imageSmoothingEnabled = true
    if (baseTpl) drawTiles(baseUrl, zoom, 256, 1)
    else {
      g.strokeStyle = darkNow ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.05)'; g.lineWidth = 1
      for (let x = (-wx % 64 + 64) % 64; x < cw; x += 64) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, ch); g.stroke() }
      for (let y = (-wy % 64 + 64) % 64; y < ch; y += 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(cw, y); g.stroke() }
    }
    if (frames.length && radarState !== 'error' && viewReady) {
      const f = frames[fi]
      const op = darkNow ? 0.86 : 0.8
      const dur = fi >= frames.length - 1 ? HOLD_MS : FRAME_MS
      const nextI = (fi + 1) % frames.length
      const fade = playing && !reduced && frames.length > 1 && nextI !== 0 ? clamp((fElapsed - (dur - FADE_MS)) / FADE_MS, 0, 1) : 0
      const rz = radarZ()
      drawTiles((z, x, y) => radarUrl(f, z, x, y), rz, 512, op * (1 - fade))
      if (fade > 0) drawTiles((z, x, y) => radarUrl(frames[nextI], z, x, y), rz, 512, op * fade)
    }
    // Range rings + sweep around the place.
    const [px0, py0] = project(p.lat, p.lon, zoom)
    let lx = px0 - wx + cw / 2, ly = py0 - wy + ch / 2
    const n = 256 * 2 ** zoom
    if (lx < -n / 2) lx += n; if (lx > n * 1.5) lx -= n
    const ring = niceRing()
    if (ring) {
      g.strokeStyle = acc; g.lineWidth = 1.2 / zs
      g.setLineDash([4 / zs, 5 / zs])
      g.font = `700 ${10.5 / zs}px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif`
      g.textAlign = 'left'; g.textBaseline = 'middle'
      for (let k = 1; k <= 3; k++) {
        const r = ring.px * k
        g.globalAlpha = 0.5 - k * 0.08
        g.beginPath(); g.arc(lx, ly, r, 0, Math.PI * 2); g.stroke()
        const lab = `${ring.s * k} ${units === 'us' ? 'mi' : 'km'}`
        const tx = lx + r * Math.cos(0.62) + 4, ty = ly + r * Math.sin(0.62)
        g.globalAlpha = 0.85
        g.fillStyle = darkNow ? 'rgba(20,18,30,.7)' : 'rgba(255,255,255,.75)'
        const w = g.measureText(lab).width
        if (tx < 4 || tx + w > cw - 8 || ty < 70 || ty > ch - 96) continue
        g.fillRect(tx - 3, ty - 7 / zs, w + 6, 14 / zs)
        g.fillStyle = acc; g.fillText(lab, tx, ty)
      }
      g.setLineDash([])
      if (playing && !reduced && typeof g.createConicGradient === 'function') {
        const R = Math.min(ring.px * 2, Math.min(cw, ch) * 0.46)
        const cg = g.createConicGradient(sweepA, lx, ly)
        cg.addColorStop(0, 'rgba(0,0,0,0)'); cg.addColorStop(0.86, 'rgba(0,0,0,0)')
        cg.addColorStop(0.995, hexA(acc, darkNow ? 0.3 : 0.22)); cg.addColorStop(1, 'rgba(0,0,0,0)')
        g.globalAlpha = 1; g.fillStyle = cg
        g.beginPath(); g.arc(lx, ly, R, 0, Math.PI * 2); g.fill()
      }
    }
    // The place itself.
    g.globalAlpha = 1
    const pulse = playing && !reduced ? (performance.now() % 1800) / 1800 : 0.35
    g.fillStyle = hexA(acc, 0.28 * (1 - pulse)); g.beginPath(); g.arc(lx, ly, (9 + 18 * pulse) / zs, 0, Math.PI * 2); g.fill()
    g.fillStyle = '#fff'; g.beginPath(); g.arc(lx, ly, 8 / zs, 0, Math.PI * 2); g.fill()
    g.fillStyle = acc; g.beginPath(); g.arc(lx, ly, 5.5 / zs, 0, Math.PI * 2); g.fill()
    g.restore()
  }
  function hexA(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex)
    if (!m) return `rgba(106,76,255,${a})`
    const v = parseInt(m[1], 16)
    return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`
  }

  // ── View control ──────────────────────────────────────────────────────────
  function centerOn(p) {
    ;[homeX, homeY] = project(p.lat, p.lon, zoom)
    // Nudge the place a little below centre: the top bar covers more than the dock.
    wx = homeX; wy = homeY - (stage.clientHeight > 380 ? 6 : 0)
    homeY = wy
    updateHomeBtn()
  }
  function updateHomeBtn() {
    const off = Math.abs(wx - homeX) + Math.abs(wy - homeY) > 14
    $('[data-act=home]').hidden = !off
  }
  function setZoom(z, fromPinch) {
    z = clamp(z, ZMIN, ZMAX)
    if (z === zoom) return
    const k = 2 ** (z - zoom)
    wx *= k; wy *= k; homeX *= k; homeY *= k
    zoom = z
    if (!reduced) zTween = { from: fromPinch ? 1 : 1 / k, start: performance.now() }
    $('[data-act=zin]').disabled = zoom >= ZMAX
    $('[data-act=zout]').disabled = zoom <= ZMIN
    renderScale(); savePrefs(); preload(); renderTicks(); requestDraw()
  }
  function renderScale() {
    cvs.setAttribute('aria-label', `Precipitation radar map${selPlace() ? ' around ' + selPlace().name : ''}`)
  }
  function select(id, auto) {
    const p = places.find((x) => x.id === id)
    if (!p) return
    selId = id
    savePrefs()
    if (cw) centerOn(p)
    preload(); renderTop(); renderPanel(); renderTicks(); renderScale(); requestDraw()
    if (!auto) { fi = frames.length - 1; fElapsed = 0; updateDock() }
  }

  // ── Stage chrome ──────────────────────────────────────────────────────────
  function renderTop() {
    const p = selPlace()
    $('.where .nm').textContent = p ? p.name : 'Add a place'
    const sub = $('.subt'), dot = $('.where .dot')
    let txt = 'Tuning in…', cls = 'dot wait'
    if (frames.length) {
      const last = frames[frames.length - 1].t
      const old = Date.now() - last > 25 * 60000
      txt = `Radar ${ago(last)}`; cls = old ? 'dot old' : 'dot'
    } else if (radarState === 'error') { txt = 'Radar offline'; cls = 'dot old' }
    sub.innerHTML = `${esc(txt)}${p?.example ? ' <span class="tag">Sample</span>' : ''}`
    dot.className = cls
  }
  function renderTicks() {
    if (!frames.length) { ticksEl.innerHTML = Array.from({ length: 13 }, () => '<i class="pend"></i>').join(''); return }
    ticksEl.innerHTML = frames.map((f, i) => `<i class="${i === fi ? 'cur' : i < fi ? 'on' : ''}${frameReady(f) ? '' : ' pend'}"></i>`).join('')
    updateDock(true)
  }
  let dockFi = -1
  function updateDock(force) {
    if (!force && dockFi === fi) return
    dockFi = fi
    const ts = ticksEl.children
    for (let i = 0; i < ts.length; i++) { ts[i].classList.toggle('cur', i === fi); ts[i].classList.toggle('on', i < fi) }
    const f = frames[fi]
    const tm = $('.tm')
    if (!f) { tm.innerHTML = '<b>--:--</b><span class="mut">Radar</span>'; return }
    const tz = fc[selId]?.tz
    const isLast = fi === frames.length - 1
    const mins = Math.round((frames[frames.length - 1].t - f.t) / 60000)
    tm.innerHTML = `<b>${esc(clock(f.t, tz))}</b><span class="${isLast ? 'now' : 'mut'}">${isLast ? 'Latest scan' : `−${mins} min`}</span>`
    track.setAttribute('aria-valuetext', clock(f.t, tz))
    track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', String(frames.length - 1)); track.setAttribute('aria-valuenow', String(fi))
  }
  function setPlaying(v) {
    wantPlay = !!v
    playing = v && frames.length > 1
    const b = $('[data-act=play]')
    b.innerHTML = svg(playing ? I.pause : I.play, 22)
    b.setAttribute('aria-label', playing ? 'Pause' : 'Play')
    fElapsed = 0; requestDraw()
  }
  function renderMsgs() {
    const p = selPlace()
    let h = ''
    if (!places.length) {
      h = `<div class="card glass"><div class="ring">${svg(I.radar, 26)}</div><h3>Where should we watch the sky?</h3>
        <p class="mut">Add your city to see live rain radar around it and the next two hours, minute by minute.</p>
        <button class="btn" data-act="places">${svg(I.search, 18, 2.4)} Find my place</button>
        <div class="tries"><span class="mut">or try a sample city</span>${EXAMPLES.slice(0, 3).map((e) => `<button data-try="${e.id}">${esc(e.name)}</button>`).join('')}</div></div>`
    } else if (radarState === 'error') {
      h = `<div class="card glass"><div class="ring">${svg(I.radar, 26)}</div><h3>Radar is out of reach</h3><p class="mut">${esc(radarErr)}</p>
        <button class="btn" data-act="retry-radar">${svg(I.refresh, 18, 2.4)} Retry</button></div>`
    } else if (radarState === 'loading' && !frames.length && p) {
      h = `<div class="card glass" style="max-width:220px"><div class="sweep"></div><h3 style="font-size:15px">Tuning in the radar…</h3></div>`
    }
    let chip = ''
    if (tilesBusy && radarState !== 'error') chip = `<div class="chipmsg glass"><span>Radar tiles didn’t load</span><button data-act="retry-tiles">Retry</button></div>`
    else if (radarState === 'stale') chip = `<div class="chipmsg glass"><span>Couldn’t refresh the radar</span><button data-act="retry-radar">Retry</button></div>`
    else if (storeErr) chip = `<div class="chipmsg glass"><span>Saved places unavailable</span><button data-act="retry-store">Retry</button></div>`
    msgs.innerHTML = (h ? `<div class="msg">${h}</div>` : '') + chip
    $('.dock').style.visibility = places.length && radarState !== 'error' ? '' : 'hidden'
    $('.zoomer').style.visibility = places.length && radarState !== 'error' ? '' : 'hidden'
    $('.top').style.visibility = places.length ? '' : 'hidden'
    $('.credit').style.visibility = places.length ? '' : 'hidden'
  }

  // ── Panel ─────────────────────────────────────────────────────────────────
  function renderPanel() {
    const p = selPlace()
    let h = ''
    if (p) {
      const f = fc[p.id]
      if (f) {
        const o = outlook(f)
        const t = f.m15.t, ps = f.m15.p
        const maxV = Math.max(0.5, ...ps)
        const bars = ps.map((v, i) => {
          const hgt = v < 0.005 ? 0 : Math.max(8, Math.sqrt(v / maxV) * 100)
          return `<div class="b${i < o.ni ? ' past' : ''}${i === o.ni ? ' nowb' : ''}"><i style="height:${hgt}%;${v >= 0.005 ? `background:${barColor(v)};` : ''}animation-delay:${i * 25}ms"></i></div>`
        }).join('')
        const L = t.length
        const ax = L ? [[0, t[0], 'l'], [Math.min(L, o.ni + 4) / L, t[Math.min(L - 1, o.ni + 4)], 'c'], [1, (t[L - 1] || 0) + 900000, 'r']] : []
        const dry = !ps.some((v) => v >= 0.005)
        h += `<section class="cardp out">
          <div class="kick mut">${svg(I.drop, 14, 2.4)} Next 2 hours<span class="sp"></span><span class="wx">${esc(WMO[f.cur.code] || '')} · ${fmtTemp(f.cur.temp)}</span></div>
          <h2 class="head">${o.head}</h2><p class="lede mut">${esc(o.lede)}</p>
          <div class="bars" aria-label="Precipitation every 15 minutes">${bars}${dry ? '<div class="dryl mut">Not a drop in the 3-hour window</div>' : ''}</div>
          <div class="axis mut">${ax.map(([k, x, a]) => `<span class="${a}" style="left:${(k * 100).toFixed(2)}%">${esc(clock(x, f.tz))}</span>`).join('')}</div>
          ${p.example ? `<div class="samp"><p>${esc(p.name)} is a sample city${p.id === autoPickedId ? ', picked because it’s the wettest of the samples right now' : ''}. Add your own place to watch your sky.</p><button class="btn sm" data-act="places">Add mine</button></div>` : ''}
          ${fcState === 'stale' ? `<div class="samp"><p>Showing the forecast from ${esc(ago(fcAt))}. ${esc(fcErr)}</p><button class="btn sm sec" data-act="retry-fc">Retry</button></div>` : ''}
        </section>`
      } else if (fcState === 'error') {
        h += `<section class="cardp"><div class="kick mut">${svg(I.drop, 14, 2.4)} Next 2 hours</div><h2 class="head" style="font-size:19px">The forecast didn’t load</h2>
          <p class="lede mut">${esc(fcErr)} The radar above still works.</p><div style="margin-top:12px"><button class="btn sec" data-act="retry-fc">${svg(I.refresh, 18, 2.4)} Retry</button></div></section>`
      } else {
        h += `<section class="cardp"><div class="skl" style="height:12px;width:40%"></div><div class="skl" style="height:26px;width:88%;margin-top:14px"></div><div class="skl" style="height:14px;width:62%;margin-top:10px"></div>
          <div class="bars">${Array.from({ length: 12 }, (_, i) => `<div class="b"><i class="skl" style="height:${18 + ((i * 37) % 60)}%;animation:rr-sh 1.3s linear infinite"></i></div>`).join('')}</div></section>`
      }
    }
    if (places.length) {
      const anyEx = places.some((x) => x.example)
      h += `<section class="cardp"><div class="kick mut">${svg(I.pin, 14, 2.4)} Your places<span class="sp"></span>${anyEx ? '<button class="link" data-act="rmex">Remove samples</button>' : ''}</div>
        <div class="places">${places.map((x) => {
          const f = fc[x.id], s = placeStatus(f)
          return `<button class="pl${x.id === selId ? ' sel' : ''}" data-sel="${esc(x.id)}"><b>${esc(x.name)}</b>
            <span class="st${s.wet ? ' wet' : ' mut'}">${s.wet ? svg(I.drop, 13, 2.6) : ''}${esc(s.t)}</span>
            <span class="tp">${f ? fmtTemp(f.cur.temp) : fcState === 'loading' ? '<span class="skl" style="width:44px;height:22px;display:block"></span>' : '<span class="mut">–</span>'}${x.example ? '<span class="tag">Sample</span>' : ''}</span></button>`
        }).join('')}${places.length < MAX_PLACES ? `<button class="pl add" data-act="places">${svg(I.plus, 18, 2.6)} Add place</button>` : ''}</div></section>`
    }
    h += `<section class="cardp"><div class="kick mut">${svg(I.radar, 14, 2.4)} Reading the radar</div>
      <div class="lgbar"></div><div class="lglab mut"><span>Drizzle</span><span>Light</span><span>Moderate</span><span>Heavy</span><span>Extreme</span></div>
      <ul class="tips mut">
        <li>${svg(I.play, 16)}<span>Each frame is a 10-minute radar scan from the last two hours. Play it to see which way the rain is moving.</span></li>
        <li>${svg(I.target, 16)}<span>Drag the map to look around, pinch or tap +/− to zoom. Rings show distance from your place.</span></li>
        <li>${svg(I.sun, 16)}<span>No color means no rain — or no radar coverage there. The 2-hour outlook comes from a forecast model, not the radar.</span></li>
      </ul></section>
      <div class="foot"><p class="mut">Radar by RainViewer · Forecast by Open-Meteo${fcAt ? ` · updated ${esc(ago(fcAt))}` : ''}</p>
      <div class="seg" role="group" aria-label="Units"><button data-units="us" class="${units === 'us' ? 'on' : ''}">°F · mi</button><button data-units="metric" class="${units === 'metric' ? 'on' : ''}">°C · km</button></div></div>`
    panel.innerHTML = h
  }

  // ── Sheet: places & search ────────────────────────────────────────────────
  let layer = null, searchSeq = 0, searchTimer = 0
  function openPlaces() {
    closeSheet(true)
    layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim" data-close></div><div class="sheet" role="dialog" aria-label="Places"><div class="grab"><span></span></div>
      <div class="shh"><h2>Places</h2><button class="ib" data-close aria-label="Close">${svg(I.x, 20, 2.4)}</button></div>
      <div class="sbody"><label class="field">${svg(I.search, 18, 2.4)}<input type="search" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder="Search a city or town" aria-label="Search a city or town"></label>
      <div class="res"></div><div class="saved"></div></div></div>`
    app.appendChild(layer)
    const sheet = layer.querySelector('.sheet'), input = layer.querySelector('input')
    renderSaved()
    requestAnimationFrame(() => requestAnimationFrame(() => layer?.classList.add('open')))
    setTimeout(() => { if (layer && places.length === 0) input.focus() }, 360)
    input.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => search(input.value), 320) })
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(searchTimer); search(input.value) } })
    let sy = null, dy = 0
    const down = (e) => { sy = e.clientY; dy = 0; sheet.classList.add('drag'); try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch {} }
    const move = (e) => { if (sy == null) return; dy = Math.max(0, e.clientY - sy); sheet.style.transform = `translateY(${dy}px)` }
    const up = () => { if (sy == null) return; sy = null; sheet.classList.remove('drag'); sheet.style.transform = ''; if (dy > 90) closeSheet() }
    for (const hd of layer.querySelectorAll('.grab,.shh')) { hd.addEventListener('pointerdown', down); hd.addEventListener('pointermove', move); hd.addEventListener('pointerup', up); hd.addEventListener('pointercancel', up) }
  }
  function closeSheet(now) {
    if (!layer) return
    const l = layer; layer = null
    clearTimeout(searchTimer); searchSeq++
    if (now || reduced) { l.remove(); return }
    l.classList.remove('open')
    setTimeout(() => l.remove(), 340)
  }
  function renderSaved() {
    const box = layer?.querySelector('.saved')
    if (!box) return
    box.innerHTML = places.length ? `<div class="sect mut">Saved</div><div class="lst">${places.map((p) => `<div class="srow">
        <button class="row" data-pick="${esc(p.id)}"><span class="ic">${svg(p.id === selId ? I.target : I.pin, 18, 2.2)}</span>
        <span class="tx"><b>${esc(p.name)}${p.example ? ' <span class="tag">Sample</span>' : ''}</b><span class="mut">${esc([p.admin, p.country].filter(Boolean).join(', '))}</span></span></button>
        <button class="ib mut" data-rm="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${svg(I.x, 18, 2.4)}</button></div>`).join('')}</div>`
      : `<p class="note mut">No places yet. Search above, or try one: ${EXAMPLES.slice(0, 3).map((e) => `<button class="link" data-try="${e.id}">${esc(e.name)}</button>`).join(' ')}</p>`
  }
  let results = []
  async function search(q) {
    const res = layer?.querySelector('.res')
    if (!res) return
    q = q.trim()
    const seq = ++searchSeq
    if (q.length < 2) { res.innerHTML = ''; results = []; return }
    res.innerHTML = `<div class="lst">${[0, 1, 2].map(() => '<div class="row"><span class="ic skl"></span><span class="tx"><span class="skl" style="height:14px;width:60%"></span><span class="skl" style="height:11px;width:40%;margin-top:6px"></span></span></div>').join('')}</div>`
    try {
      const d = await getJson(`${GEO}?name=${encodeURIComponent(q)}&count=8&language=en&format=json`, 86400)
      if (seq !== searchSeq || !layer) return
      results = (d.results || []).filter((r) => num(r.latitude) != null && num(r.longitude) != null)
      res.innerHTML = results.length ? `<div class="sect mut">Results</div><div class="lst">${results.map((r, i) => `<button class="row" data-geo="${i}"><span class="ic">${svg(I.pin, 18, 2.2)}</span>
          <span class="tx"><b>${esc(r.name)}</b><span class="mut">${esc([r.admin1, r.country].filter(Boolean).join(', '))}</span></span></button>`).join('')}</div>`
        : `<p class="note mut">No place called “${esc(q)}”. Check the spelling or try a nearby larger town.</p>`
    } catch (e) {
      if (seq !== searchSeq || !layer) return
      res.innerHTML = `<p class="note mut">Search failed: ${esc(e?.message || 'network error')} <button class="link" data-act="research">Retry</button></p>`
    }
  }
  function addPlace(p) {
    const ex = places.find((x) => x.id === p.id)
    if (ex) { if (ex.example) { ex.example = false; putPlace(ex) } select(ex.id); closeSheet(); return }
    if (places.length >= MAX_PLACES) { toast(`Up to ${MAX_PLACES} places — remove one first`); return }
    const rec = { id: p.id, name: p.name, admin: p.admin || '', country: p.country || '', lat: p.lat, lon: p.lon, at: Date.now(), example: false }
    places.push(rec); sortPlaces(); putPlace(rec)
    autoPick = false
    select(rec.id)
    closeSheet()
    renderMsgs(); loadForecast()
  }
  function removePlaces(list, label) {
    if (!list.length) return
    const ids = new Set(list.map((p) => p.id)), prevSel = selId
    places = places.filter((p) => !ids.has(p.id))
    list.forEach(delPlace)
    if (ids.has(selId)) { selId = places[0]?.id || null; savePrefs(); if (selId) select(selId, true) }
    renderTop(); renderPanel(); renderMsgs(); renderSaved(); requestDraw()
    toast(label, () => {
      list.forEach((p) => { if (!places.some((x) => x.id === p.id)) { places.push(p); putPlace(p) } })
      sortPlaces()
      if (!selId || (ids.has(prevSel) && selId !== prevSel)) select(ids.has(prevSel) ? prevSel : list[0].id, true)
      renderTop(); renderPanel(); renderMsgs(); renderSaved(); requestDraw()
    })
  }

  // ── Toast ─────────────────────────────────────────────────────────────────
  let toastEl = null, toastTimer = 0
  function toast(text, undo) {
    toastEl?.remove(); clearTimeout(toastTimer)
    const t = document.createElement('div')
    t.className = 'toast'; t.setAttribute('role', 'status')
    t.innerHTML = `<span>${esc(text)}</span>${undo ? '<button>Undo</button>' : ''}`
    if (undo) t.querySelector('button').addEventListener('click', () => { undo(); hide() })
    app.appendChild(t); toastEl = t
    requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add('show')))
    const hide = () => { clearTimeout(toastTimer); t.classList.remove('show'); setTimeout(() => t.remove(), 320); if (toastEl === t) toastEl = null }
    toastTimer = setTimeout(hide, undo ? 5000 : 2800)
  }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act],[data-sel],[data-try],[data-units],[data-close],[data-geo],[data-pick],[data-rm]')
    if (!el || !app.contains(el)) return
    if (el.hasAttribute('data-close')) return closeSheet()
    if (el.dataset.sel) return select(el.dataset.sel)
    if (el.dataset.pick) { select(el.dataset.pick); return closeSheet() }
    if (el.dataset.rm) { const p = places.find((x) => x.id === el.dataset.rm); if (p) removePlaces([p], `Removed ${p.name}`); return }
    if (el.dataset.geo) { const r = results[+el.dataset.geo]; if (r) addPlace({ id: String(r.id ?? `${r.latitude},${r.longitude}`), name: r.name, admin: r.admin1, country: r.country, lat: r.latitude, lon: r.longitude }); return }
    if (el.dataset.try) { const x = EXAMPLES.find((p) => p.id === el.dataset.try); if (x) addPlace(x); return }
    if (el.dataset.units) { units = el.dataset.units; savePrefs(); renderPanel(); renderScale(); requestDraw(); return }
    switch (el.dataset.act) {
      case 'places': return openPlaces()
      case 'play': if (fi >= frames.length - 1 && !playing) { fi = 0; updateDock() } return setPlaying(!playing)
      case 'zin': return setZoom(zoom + 1)
      case 'zout': return setZoom(zoom - 1)
      case 'home': { const p = selPlace(); if (p) { centerOn(p); preload(); requestDraw() } return }
      case 'retry-radar': return loadRadar(false)
      case 'retry-tiles': { for (const e of imgs.values()) if (e.ok === -1) e.err = 0; tilesBusy = false; renderMsgs(); preload(); requestDraw(); return }
      case 'retry-fc': fcState = 'loading'; renderPanel(); return loadForecast()
      case 'retry-store': return loadStore().then(() => { if (!selPlace() && places[0]) select(places[0].id, true); renderPanel(); renderMsgs(); loadForecast() })
      case 'rmex': return removePlaces(places.filter((p) => p.example), 'Sample cities removed')
      case 'research': { const i = layer?.querySelector('input'); if (i) search(i.value); return }
    }
  })
  const onKey = (e) => { if (e.key === 'Escape' && layer) closeSheet() }
  document.addEventListener('keydown', onKey)

  // Map: drag to pan, pinch / double-tap to zoom.
  const pts = new Map()
  let pinch0 = 0, lastTap = 0, tapStart = null
  cvs.addEventListener('pointerdown', (e) => {
    try { cvs.setPointerCapture?.(e.pointerId) } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch0 = Math.hypot(a.x - b.x, a.y - b.y) }
    tapStart = pts.size === 1 ? { x: e.clientX, y: e.clientY, t: performance.now() } : null
  })
  cvs.addEventListener('pointermove', (e) => {
    const prev = pts.get(e.pointerId)
    if (!prev) return
    const cur = { x: e.clientX, y: e.clientY }
    pts.set(e.pointerId, cur)
    if (pts.size === 1) {
      wx -= (cur.x - prev.x) / zs; wy -= (cur.y - prev.y) / zs
      updateHomeBtn(); requestDraw()
    } else if (pts.size === 2 && pinch0) {
      const [a, b] = [...pts.values()]
      const r = Math.hypot(a.x - b.x, a.y - b.y) / pinch0
      if (r > 1.6) { setZoom(zoom + 1, true); pinch0 *= 2 } else if (r < 0.62) { setZoom(zoom - 1, true); pinch0 /= 2 }
    }
  })
  const endPtr = (e) => {
    if (!pts.has(e.pointerId)) return
    pts.delete(e.pointerId)
    if (pts.size < 2) pinch0 = 0
    if (!pts.size) {
      if (tapStart && Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y) < 10 && performance.now() - tapStart.t < 300) {
        const now = performance.now()
        if (now - lastTap < 320) {
          const r = cvs.getBoundingClientRect()
          wx += (e.clientX - r.left - cw / 2); wy += (e.clientY - r.top - ch / 2)
          setZoom(zoom + 1); lastTap = 0
        } else lastTap = now
      }
      preload(); renderTicks()
    }
  }
  cvs.addEventListener('pointerup', endPtr)
  cvs.addEventListener('pointercancel', endPtr)

  // Timeline scrub.
  let scrubbing = false
  const scrubTo = (x) => {
    if (!frames.length) return
    const r = track.getBoundingClientRect()
    const k = clamp((x - r.left) / Math.max(1, r.width), 0, 1)
    const n = Math.round(k * (frames.length - 1))
    if (n !== fi) { fi = n; fElapsed = 0; updateDock(); requestDraw() }
  }
  track.addEventListener('pointerdown', (e) => { scrubbing = true; try { track.setPointerCapture?.(e.pointerId) } catch {}; if (playing) setPlaying(false); scrubTo(e.clientX) })
  track.addEventListener('pointermove', (e) => { if (scrubbing) scrubTo(e.clientX) })
  track.addEventListener('pointerup', () => { scrubbing = false })
  track.addEventListener('pointercancel', () => { scrubbing = false })
  track.addEventListener('keydown', (e) => {
    if (!frames.length) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); if (playing) setPlaying(false); fi = clamp(fi + (e.key === 'ArrowLeft' ? -1 : 1), 0, frames.length - 1); updateDock(); requestDraw() }
  })

  // Size.
  const resize = () => {
    const h = root.clientHeight || app.clientHeight
    app.classList.toggle('compact', h > 0 && h < 500)
    app.classList.toggle('short', h > 0 && h < 360)
    const r = stage.getBoundingClientRect()
    const nw = Math.round(r.width), nh = Math.round(r.height)
    dpr = Math.min(2, window.devicePixelRatio || 1)
    if (nw === cw && nh === ch && cvs.width === Math.round(nw * dpr)) return
    const first = !cw
    cw = nw; ch = nh
    cvs.width = Math.round(cw * dpr); cvs.height = Math.round(ch * dpr)
    cvs.style.height = '100%'
    const p = selPlace()
    if (p && (first || !homeX)) centerOn(p)
    preload(); renderScale(); renderTicks(); requestDraw()
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
  ro?.observe(stage); ro?.observe(root)

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  let pollR = 0, pollF = 0, tickClock = 0
  const startPoll = () => {
    stopPoll()
    pollR = setInterval(() => { if (!ctx.paused) loadRadar(true) }, 5 * 60000)
    pollF = setInterval(() => { if (!ctx.paused) loadForecast() }, 10 * 60000)
    tickClock = setInterval(() => { if (!ctx.paused) renderTop() }, 30000)
  }
  const stopPoll = () => { clearInterval(pollR); clearInterval(pollF); clearInterval(tickClock); pollR = pollF = tickClock = 0 }
  const offTheme = ctx.onThemeChange?.(() => {
    applyTheme()
    const before = baseTpl
    readBase()
    if (before && before !== baseTpl) { const pre = before.slice(0, before.indexOf('{')); for (const [k, e] of imgs) if (pre && k.startsWith(pre)) { e.img.onload = e.img.onerror = null; imgs.delete(k) } }
    requestDraw()
  })
  const offPause = ctx.onPause?.(() => { stopPoll(); if (raf) cancelAnimationFrame(raf); raf = 0; lastT = 0 })
  const offResume = ctx.onResume?.(() => {
    startPoll()
    if (Date.now() - radarAt > 4 * 60000) loadRadar(true)
    if (Date.now() - fcAt > 8 * 60000) loadForecast()
    requestDraw()
  })
  ctx.onCleanup(() => {
    alive = false
    if (raf) cancelAnimationFrame(raf); raf = 0
    stopPoll(); clearTimeout(tileTimer); clearTimeout(toastTimer); clearTimeout(searchTimer)
    ro?.disconnect()
    document.removeEventListener('keydown', onKey)
    try { offTheme?.(); offPause?.(); offResume?.() } catch {}
    for (const e of imgs.values()) { e.img.onload = e.img.onerror = null }
    imgs.clear()
  })

  // ── Boot ──────────────────────────────────────────────────────────────────
  $('[data-act=zin]').disabled = zoom >= ZMAX
  $('[data-act=zout]').disabled = zoom <= ZMIN
  setPlaying(false); wantPlay = !reduced
  renderTicks(); renderTop(); renderMsgs(); renderPanel()
  resize()
  const radarP = loadRadar(false)
  await loadStore()
  if (!selPlace()) selId = places[0]?.id || null
  if (selPlace()) { const p = selPlace(); if (cw) centerOn(p) }
  if (!autoPick) viewReady = true
  renderTop(); renderMsgs(); renderPanel(); renderScale(); preload(); requestDraw()
  const fcP = loadForecast().finally(() => { viewReady = true; if (alive) { preload(); renderTicks(); requestDraw() } })
  await Promise.all([radarP, fcP])
  if (alive && !ctx.paused) startPoll()
}
