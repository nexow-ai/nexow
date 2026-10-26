// nexow:mobile-ready
// Time Zones — plan a call across cities. Every city gets a 24-hour strip of its own local
// hours, all lined up on the same instants, so one coral bar dropped anywhere reads the time
// everywhere at once. Drag the strips or the overlap ribbon at the bottom to scrub; the hero
// says who is in working hours, and "Best times" finds the windows that suit everyone.
//
// STORAGE (ctx.store, one key per record so two devices never clobber each other)
//   zone:<id> -> { id, tz (IANA), name, country, ws, we (workday start/end, local hours,
//                  half-hour steps), home (bool), order, sample? }
//   meta      -> { seeded: true }   example cities are only ever added once
// ctx.state  -> { h24 (bool), dur (meeting minutes) }   UI prefs only
// No network: every offset comes from the device's Intl time-zone database (DST aware).

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('tz')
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
  // Signature: a sun-and-night spectrum (indigo nights, periwinkle edges, sunny workdays)
  // cut by one coral "call" bar.
  let dark = false, P = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#0d1230', 0.35) : mix(bg0, '#eceff8', 0.85)
    P = {
      night: dark ? '#262f68' : '#2c3770',
      fringe: dark ? '#4a5ca8' : '#a9bdf0',
      work: dark ? '#f6c94e' : '#ffd25e',
      nightTx: dark ? '#a3adf0' : '#b7c1f2',
      fringeTx: dark ? '#dfe5ff' : '#2a3566',
      workTx: dark ? '#4a3500' : '#5c4300',
      coral: dark ? '#ff7a5c' : '#f0532f'
    }
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.055) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', '#3b4a8a', 0.07),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.48),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#1f2a5c', 0.11),
      '--ac': P.coral,
      '--ac-soft': dark ? 'rgba(255,122,92,.16)' : 'rgba(240,83,47,.11)',
      '--ac-ink': '#ffffff',
      '--night': P.night, '--fringe': P.fringe, '--work': P.work,
      '--night-tx': P.nightTx, '--fringe-tx': P.fringeTx, '--work-tx': P.workTx,
      '--ok': dark ? '#4ade80' : '#15803d',
      '--ink': dark ? '#11163a' : '#1b2250',
      '--shadow': dark ? '0 0 #0000' : '0 1px 2px rgba(20,30,80,.05), 0 10px 28px rgba(20,30,80,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.58)' : 'rgba(12,16,40,.32)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── time maths ─────────────────────────
  const LOC = 'en-US'
  const MIN = 60000, HOUR = 3600000, DAY = 86400000
  const pad = (n) => String(n).padStart(2, '0')
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const validTz = new Map()
  const isTz = (tz) => {
    if (validTz.has(tz)) return validTz.get(tz)
    let ok = false
    try { new Intl.DateTimeFormat(LOC, { timeZone: tz }); ok = true } catch {}
    validTz.set(tz, ok)
    return ok
  }
  const partF = new Map()
  const offCache = new Map()
  // minutes to add to UTC to get the wall clock of `tz` at instant t (cached per tz per hour)
  function off(tz, t) {
    const hk = tz + '|' + Math.floor(t / HOUR)
    const hit = offCache.get(hk)
    if (hit != null) return hit
    let f = partF.get(tz)
    if (!f) {
      f = new Intl.DateTimeFormat(LOC, { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
      partF.set(tz, f)
    }
    const o = {}
    for (const p of f.formatToParts(new Date(t))) o[p.type] = p.value
    const wallUtc = Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour % 24, +o.minute)
    const v = Math.round((wallUtc - Math.floor(t / MIN) * MIN) / MIN)
    if (offCache.size > 6000) offCache.clear()
    offCache.set(hk, v)
    return v
  }
  const local = (tz, t) => new Date(t + off(tz, t) * MIN) // read with getUTC*
  const minOfDay = (tz, t) => { const d = local(tz, t); return d.getUTCHours() * 60 + d.getUTCMinutes() }
  const dayKey = (d) => d.getUTCFullYear() * 10000 + d.getUTCMonth() * 100 + d.getUTCDate()
  // instant of local midnight Y-M-D in tz
  function midnight(tz, y, m, d) {
    const base = Date.UTC(y, m, d)
    let t = base - off(tz, base) * MIN
    t = base - off(tz, t) * MIN
    return t
  }
  const abbrF = new Map()
  function abbr(tz, t) {
    const k = tz + '|' + Math.floor(t / HOUR)
    if (abbrF.has(k)) return abbrF.get(k)
    let s = ''
    try { s = new Intl.DateTimeFormat(LOC, { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(t)).find((p) => p.type === 'timeZoneName')?.value || '' } catch {}
    if (!s || /^GMT[+-]?\d/.test(s) || s === 'GMT') { const o = off(tz, t); s = o === 0 ? 'GMT' : `GMT${o > 0 ? '+' : '−'}${Math.floor(Math.abs(o) / 60)}${Math.abs(o) % 60 ? ':' + pad(Math.abs(o) % 60) : ''}` }
    abbrF.set(k, s)
    return s
  }
  const fDate = new Intl.DateTimeFormat(LOC, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
  const fWd = new Intl.DateTimeFormat(LOC, { timeZone: 'UTC', weekday: 'short' })
  const wdD = (d) => `${fWd.format(d)} ${d.getUTCDate()}`
  let h24 = !!ctx.state?.h24
  const hm = (mins, withAp = true) => {
    mins = ((Math.round(mins) % 1440) + 1440) % 1440
    const h = Math.floor(mins / 60), m = mins % 60
    if (h24) return `${pad(h)}:${pad(m)}`
    return `${h % 12 || 12}:${pad(m)}${withAp ? (h < 12 ? ' AM' : ' PM') : ''}`
  }
  const apOf = (mins) => (((mins % 1440) + 1440) % 1440 < 720 ? 'AM' : 'PM')
  function range(a, b) { // minutes-of-day a..b
    if (h24) return `${hm(a)} – ${hm(b)}`
    return apOf(a) === apOf(b) ? `${hm(a, false)} – ${hm(b)}` : `${hm(a)} – ${hm(b)}`
  }
  const hourLabel = (h) => (h24 ? pad(h) : `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`)
  const diffTxt = (m) => {
    if (m === 0) return 'same time'
    const a = Math.abs(m), s = m > 0 ? '+' : '−'
    return `${s}${Math.floor(a / 60)}${a % 60 ? ':' + pad(a % 60) : ''} h`
  }
  const fmtWork = (h) => (h24 || h % 1 ? hm(h * 60) : `${h % 12 || 12} ${h < 12 || h === 24 ? 'AM' : 'PM'}`)
  const durTxt = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}${m % 60 ? '.5' : ''} hr`)

  // status of a city at a local minute-of-day: 2 = working, 1 = early/evening, 0 = night
  function status(z, mins) {
    const h = mins / 60
    if (h >= z.ws && h < z.we) return 2
    if ((h >= z.ws - 2 && h < z.ws) || (h >= z.we && h < Math.min(z.we + 4, 23))) return 1
    return 0
  }
  const statusName = (z, mins) => { const s = status(z, mins); return s === 2 ? 'Working' : s === 1 ? (mins / 60 < z.ws ? 'Early' : 'Evening') : 'Asleep' }
  // worst status across a meeting [t, t+dur]
  function meetStatus(z, t, dur) {
    let w = 2
    for (let k = 0; k <= dur; k += 15) {
      const tt = t + Math.min(k, dur - 1) * MIN
      w = Math.min(w, status(z, minOfDay(z.tz, tt)))
      if (!w) break
    }
    return w
  }

  // ───────────────────────── cities ─────────────────────────
  const CITY_SRC = `San Francisco|United States|America/Los_Angeles;Los Angeles|United States|America/Los_Angeles;Seattle|United States|America/Los_Angeles;Vancouver|Canada|America/Vancouver;Denver|United States|America/Denver;Phoenix|United States|America/Phoenix;Chicago|United States|America/Chicago;Austin|United States|America/Chicago;Mexico City|Mexico|America/Mexico_City;New York|United States|America/New_York;Boston|United States|America/New_York;Miami|United States|America/New_York;Washington, D.C.|United States|America/New_York;Toronto|Canada|America/Toronto;Montreal|Canada|America/Toronto;Halifax|Canada|America/Halifax;St. John's|Canada|America/St_Johns;Honolulu|United States|Pacific/Honolulu;Anchorage|United States|America/Anchorage;Bogotá|Colombia|America/Bogota;Lima|Peru|America/Lima;Santiago|Chile|America/Santiago;Buenos Aires|Argentina|America/Argentina/Buenos_Aires;São Paulo|Brazil|America/Sao_Paulo;Rio de Janeiro|Brazil|America/Sao_Paulo;Caracas|Venezuela|America/Caracas;Reykjavík|Iceland|Atlantic/Reykjavik;Lisbon|Portugal|Europe/Lisbon;London|United Kingdom|Europe/London;Dublin|Ireland|Europe/Dublin;Paris|France|Europe/Paris;Madrid|Spain|Europe/Madrid;Barcelona|Spain|Europe/Madrid;Amsterdam|Netherlands|Europe/Amsterdam;Brussels|Belgium|Europe/Brussels;Berlin|Germany|Europe/Berlin;Munich|Germany|Europe/Berlin;Zurich|Switzerland|Europe/Zurich;Geneva|Switzerland|Europe/Zurich;Milan|Italy|Europe/Rome;Rome|Italy|Europe/Rome;Vienna|Austria|Europe/Vienna;Prague|Czechia|Europe/Prague;Warsaw|Poland|Europe/Warsaw;Copenhagen|Denmark|Europe/Copenhagen;Stockholm|Sweden|Europe/Stockholm;Oslo|Norway|Europe/Oslo;Helsinki|Finland|Europe/Helsinki;Athens|Greece|Europe/Athens;Istanbul|Türkiye|Europe/Istanbul;Kyiv|Ukraine|Europe/Kyiv,Europe/Kiev;Bucharest|Romania|Europe/Bucharest;Moscow|Russia|Europe/Moscow;Cairo|Egypt|Africa/Cairo;Lagos|Nigeria|Africa/Lagos;Casablanca|Morocco|Africa/Casablanca;Nairobi|Kenya|Africa/Nairobi;Johannesburg|South Africa|Africa/Johannesburg;Cape Town|South Africa|Africa/Johannesburg;Accra|Ghana|Africa/Accra;Tel Aviv|Israel|Asia/Jerusalem;Riyadh|Saudi Arabia|Asia/Riyadh;Dubai|United Arab Emirates|Asia/Dubai;Tehran|Iran|Asia/Tehran;Karachi|Pakistan|Asia/Karachi;Mumbai|India|Asia/Kolkata,Asia/Calcutta;Bangalore|India|Asia/Kolkata,Asia/Calcutta;New Delhi|India|Asia/Kolkata,Asia/Calcutta;Kathmandu|Nepal|Asia/Kathmandu,Asia/Katmandu;Dhaka|Bangladesh|Asia/Dhaka;Bangkok|Thailand|Asia/Bangkok;Ho Chi Minh City|Vietnam|Asia/Ho_Chi_Minh,Asia/Saigon;Jakarta|Indonesia|Asia/Jakarta;Singapore|Singapore|Asia/Singapore;Kuala Lumpur|Malaysia|Asia/Kuala_Lumpur;Manila|Philippines|Asia/Manila;Hong Kong|China|Asia/Hong_Kong;Shanghai|China|Asia/Shanghai;Beijing|China|Asia/Shanghai;Shenzhen|China|Asia/Shanghai;Taipei|Taiwan|Asia/Taipei;Seoul|South Korea|Asia/Seoul;Tokyo|Japan|Asia/Tokyo;Osaka|Japan|Asia/Tokyo;Perth|Australia|Australia/Perth;Adelaide|Australia|Australia/Adelaide;Brisbane|Australia|Australia/Brisbane;Sydney|Australia|Australia/Sydney;Melbourne|Australia|Australia/Melbourne;Auckland|New Zealand|Pacific/Auckland;Fiji|Fiji|Pacific/Fiji;UTC|Coordinated Universal Time|UTC`
  const CITIES = CITY_SRC.split(';').map((r) => {
    const [name, country, tzs] = r.split('|')
    const tz = tzs.split(',').find(isTz)
    return tz ? { name, country, tz } : null
  }).filter(Boolean)
  const POPULAR = ['London', 'New York', 'San Francisco', 'Paris', 'Berlin', 'Tokyo', 'Singapore', 'Sydney', 'Dubai', 'Bangalore', 'São Paulo', 'Toronto']
  const EXAMPLES = ['London', 'Tokyo', 'San Francisco', 'Bangalore', 'New York', 'Sydney']
  const norm = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const tzCity = (tz) => CITIES.find((c) => c.tz === tz)
  const tzName = (tz) => tzCity(tz)?.name || String(tz).split('/').pop().replace(/_/g, ' ')
  let IANA = []
  try { IANA = (Intl.supportedValuesOf?.('timeZone') || []).filter((z) => !CITIES.some((c) => c.tz === z)) } catch {}
  const deviceTz = (() => { try { const z = Intl.DateTimeFormat().resolvedOptions().timeZone; return isTz(z) ? z : 'UTC' } catch { return 'UTC' } })()

  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    home: '<path d="M4 11l8-6.5 8 6.5"/><path d="M6.5 9.5V19h11V9.5"/>',
    left: '<path d="M14.5 6l-6 6 6 6"/>',
    right: '<path d="M9.5 6l6 6-6 6"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
    spark: '<path d="M12 3.5l1.9 5.2 5.6.3-4.4 3.5 1.5 5.4L12 14.8l-4.6 3.1 1.5-5.4-4.4-3.5 5.6-.3z"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    up: '<path d="M6 14.5l6-6 6 6"/>',
    down: '<path d="M6 9.5l6 6 6-6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5s1.2-6.1 3.8-8.5z"/>'
  }
  const DURS = [30, 60, 90, 120]

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'tz-app'
  app.innerHTML = `
<style>
#root.tz{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.tz>#tz-app{overflow:hidden!important;min-height:0}
#tz-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#tz-app *{box-sizing:border-box}
#tz-app [hidden]{display:none!important}
#root #tz-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .12s}
#root #tz-app button:active{transform:scale(.96)}
#root #tz-app button:disabled{opacity:.45}
#root #tz-app svg{max-height:none!important}
#root #tz-app p,#root #tz-app h1,#root #tz-app h2{overflow-wrap:normal}
#tz-app .ic{width:20px;height:20px;flex:none}
#tz-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px 24px}
/* header */
#tz-app .hd{display:flex;align-items:center;gap:10px;padding:2px 2px 12px}
#tz-app .hd .t{flex:1;min-width:0}
#tz-app .eyebrow{font-size:12.5px;font-weight:750;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tz-app .ttl{margin:2px 0 0;font-size:30px;line-height:1.08;font-weight:800;letter-spacing:-.025em;white-space:nowrap}
#root #tz-app .fmt{display:flex;height:40px;padding:3px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);flex:none}
#root #tz-app .fmt button{width:40px;height:34px;border-radius:17px;font-size:13px;font-weight:750;color:var(--mu)}
#root #tz-app .fmt button.on{background:var(--tx);color:var(--sf)}
#root #tz-app .add{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--ac);color:#fff;flex:none;box-shadow:0 8px 20px -10px var(--ac)}
#root #tz-app .add .ic{width:22px;height:22px}
/* hero */
#tz-app .hero{position:relative;border-radius:26px;padding:16px 16px 14px 18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden}
#tz-app .hero::before{content:"";position:absolute;left:0;top:0;bottom:0;width:5px;background:var(--ac)}
#tz-app .htop{display:flex;align-items:center;gap:8px;min-width:0}
#tz-app .hk{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#tz-app .live{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 9px;border-radius:11px;background:var(--ac-soft);color:var(--ac);font-size:11px;font-weight:800;letter-spacing:.08em;flex:none}
#tz-app .live i{width:7px;height:7px;border-radius:50%;background:var(--ac);animation:tz-pulse 1.8s infinite}
@keyframes tz-pulse{0%{box-shadow:0 0 0 0 rgba(240,83,47,.5)}70%{box-shadow:0 0 0 7px rgba(240,83,47,0)}100%{box-shadow:0 0 0 0 rgba(240,83,47,0)}}
#tz-app .hmain{display:flex;align-items:center;gap:12px;margin-top:4px}
#tz-app .hmain .l{flex:1;min-width:0}
#tz-app .big{font-size:46px;font-weight:800;letter-spacing:-.035em;line-height:1.02;white-space:nowrap}
#tz-app .big small{font-size:.42em;letter-spacing:0;margin-left:4px;font-weight:750;color:var(--mu)}
#tz-app .rng{margin-top:3px;font-size:14.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tz-app .rng b{color:var(--tx);font-weight:750}
#tz-app .ring{width:80px;height:80px;flex:none;position:relative}
#tz-app .ring svg{width:80px;height:80px;display:block;transform:rotate(-90deg)}
#tz-app .ring b{position:absolute;inset:0;display:grid;place-items:center;font-size:20px;font-weight:800;letter-spacing:-.02em;line-height:1;text-align:center}
#tz-app .ring b small{display:block;font-size:10px;font-weight:700;color:var(--mu);letter-spacing:0;margin-top:2px}
#tz-app .verdict{display:flex;align-items:center;gap:10px;margin-top:12px;padding:9px 6px 9px 12px;border-radius:16px;background:var(--sf2);min-height:48px}
#tz-app .verdict .vi{width:28px;height:28px;border-radius:14px;display:grid;place-items:center;flex:none;background:var(--night);color:#fff}
#tz-app .verdict .vi .ic{width:16px;height:16px}
#tz-app .verdict.ok .vi{background:var(--ok)}
#tz-app .verdict.mid .vi{background:var(--fringe);color:var(--fringe-tx)}
#tz-app .verdict .vt{flex:1;min-width:0}
#tz-app .verdict .vt b{display:block;font-size:14.5px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tz-app .verdict .vt small{display:block;font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #tz-app .vbest{height:36px;padding:0 12px;border-radius:18px;background:var(--ac);color:#fff;font-size:13.5px;font-weight:800;display:flex;align-items:center;gap:5px;flex:none}
#root #tz-app .vbest .ic{width:15px;height:15px}
#tz-app .verdict.ok.pop{animation:tz-pop .45s cubic-bezier(.2,.9,.3,1.4)}
@keyframes tz-pop{0%{transform:scale(1)}40%{transform:scale(1.035)}100%{transform:scale(1)}}
/* plan row */
#tz-app .plan{display:flex;align-items:center;gap:8px;margin:12px 0 0}
#tz-app .daynav{flex:1;min-width:0;display:flex;align-items:center;height:46px;border-radius:23px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);padding:0 1px}
#root #tz-app .daynav button.ar{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;color:var(--tx);flex:none}
#root #tz-app .daynav button.ar:disabled{opacity:.25}
#root #tz-app .daynav .dl{flex:1;min-width:0;height:44px;font-size:15px;font-weight:750;text-align:center;overflow:hidden;text-overflow:ellipsis}
#root #tz-app .daynav .dl small{color:var(--mu);font-weight:650;margin-left:5px;font-size:13px}
#root #tz-app .durb{height:46px;padding:0 14px 0 11px;border-radius:23px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);display:flex;align-items:center;gap:6px;font-size:15px;font-weight:750;flex:none}
#root #tz-app .durb .ic{width:18px;height:18px;color:var(--ac)}
/* zones */
#tz-app .zones{position:relative;margin-top:12px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;touch-action:pan-y}
#tz-app .ex{position:relative;z-index:3;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 14px;background:linear-gradient(var(--ac-soft),var(--ac-soft)),var(--sf);font-size:13.5px;font-weight:650}
#tz-app .ex span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #tz-app .ex button{height:34px;padding:0 14px;border-radius:17px;background:var(--sf);font-size:13.5px;font-weight:750}
#tz-app .zr{position:relative;padding:11px 14px 9px;opacity:0;animation:tz-in .42s cubic-bezier(.2,.8,.2,1) forwards;animation-delay:calc(var(--i,0) * 50ms)}
#tz-app .zr+.zr{border-top:1px solid var(--hair)}
#tz-app .zr.flash{animation:tz-in .42s cubic-bezier(.2,.8,.2,1) forwards,tz-flash 1.2s ease-out}
@keyframes tz-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes tz-flash{0%,30%{background:var(--ac-soft)}100%{background:transparent}}
#tz-app .zh{position:relative;z-index:3;display:flex;align-items:flex-start;gap:10px;min-height:40px;margin-bottom:7px}
#tz-app .zn{flex:1;min-width:0}
#tz-app .zn b{display:flex;align-items:center;gap:5px;font-size:16.5px;font-weight:750;white-space:nowrap;overflow:hidden}
#tz-app .zn b span{overflow:hidden;text-overflow:ellipsis}
#tz-app .zn b .ic{width:15px;height:15px;color:var(--ac);flex:none}
#tz-app .zn small{display:block;margin-top:1px;font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tz-app .zt{text-align:right;flex:none}
#tz-app .zt b{display:block;font-size:19px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#tz-app .zt b em{font-style:normal;font-size:11px;font-weight:800;padding:2px 6px;border-radius:7px;background:var(--sf2);color:var(--mu);margin-right:6px;vertical-align:3px;letter-spacing:.03em}
#tz-app .zt small{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:700;color:var(--mu);white-space:nowrap}
#tz-app .zt small i{width:8px;height:8px;border-radius:3px;background:var(--night)}
#tz-app .zt small.s2 i{background:var(--work);box-shadow:0 0 0 1px rgba(160,110,0,.25)}
#tz-app .zt small.s1 i{background:var(--fringe)}
#tz-app .strip{position:relative;z-index:0;display:grid;grid-template-columns:repeat(24,1fr);height:28px;border-radius:9px;overflow:hidden}
#tz-app .strip i{display:grid;place-items:center;font-style:normal;font-size:10px;font-weight:750;letter-spacing:-.03em;background:var(--night);color:var(--night-tx);box-shadow:inset -1px 0 0 rgba(0,0,0,.08)}
#tz-app .strip i.s1{background:var(--fringe);color:var(--fringe-tx)}
#tz-app .strip i.s2{background:var(--work);color:var(--work-tx)}
#tz-app .strip i.mid{box-shadow:inset 2px 0 0 var(--sf)}
#tz-app .days{position:relative;height:16px;margin-top:3px;font-size:10.5px;font-weight:750;color:var(--mu);letter-spacing:.02em}
#tz-app .days span{position:absolute;top:0;white-space:nowrap;padding-left:4px;border-left:1.5px solid var(--hair);line-height:14px}
#tz-app .days span.r{transform:translateX(-100%);padding:0 4px 0 0;border-left:0;border-right:1.5px solid var(--hair)}
#tz-app .band{position:absolute;top:0;bottom:0;z-index:2;pointer-events:none;background:rgba(240,83,47,.13);border-left:2.5px solid var(--ac);will-change:left}
#tz-app .band.anim,#tz-app .thumb.anim{transition:left .38s cubic-bezier(.2,.8,.2,1),width .3s}
#tz-app .band::before{content:"";position:absolute;top:-1px;left:-7.5px;width:12px;height:12px;border-radius:0 0 6px 6px;background:var(--ac)}
#tz-app .nowl{position:absolute;top:0;bottom:0;z-index:1;width:0;border-left:1.5px dashed var(--mu);opacity:.55;pointer-events:none}
#tz-app .legend{display:flex;gap:14px;justify-content:center;margin:10px 0 0;font-size:12px;font-weight:650;color:var(--mu);flex-wrap:wrap}
#tz-app .legend span{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
#tz-app .legend i{width:12px;height:12px;border-radius:4px;background:var(--night)}
#tz-app .legend i.s2{background:var(--work)}
#tz-app .legend i.s1{background:var(--fringe)}
#tz-app .startp{position:relative;z-index:3;padding:16px 14px 16px;border-top:1px solid var(--hair);text-align:center;background:var(--sf)}
#tz-app .startp b{display:block;font-size:16.5px;font-weight:800}
#tz-app .startp p{margin:4px 0 12px;font-size:13.5px;color:var(--mu)}
#tz-app .chips{display:flex;flex-wrap:wrap;gap:6px;justify-content:center}
#root #tz-app .chip{height:36px;padding:0 13px;border-radius:18px;background:var(--sf2);font-size:13.5px;font-weight:700;color:var(--tx)}
#root #tz-app .tryb{margin-top:12px;height:44px;padding:0 20px;border-radius:22px;background:var(--ink);color:#fff;font-weight:800;font-size:14.5px;display:inline-flex;align-items:center;gap:7px}
#root #tz-app .tryb .ic{width:17px;height:17px;color:var(--work)}
/* best */
#tz-app .row-l{display:flex;align-items:center;justify-content:space-between;margin:22px 4px 8px;gap:10px}
#tz-app .row-l h2{margin:0;font-size:13px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#tz-app .row-l span{font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tz-app .best{display:flex;flex-direction:column;gap:8px}
#root #tz-app .bw{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;min-height:66px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:left;opacity:0;animation:tz-in .42s cubic-bezier(.2,.8,.2,1) forwards;animation-delay:calc(var(--i,0) * 60ms)}
#root #tz-app .bw.on{box-shadow:inset 0 0 0 2px var(--ac),var(--shadow)}
#tz-app .bw .rk{width:34px;height:34px;border-radius:12px;display:grid;place-items:center;flex:none;background:var(--sf2);color:var(--mu);font-weight:800;font-size:14px}
#tz-app .bw.top .rk{background:var(--work);color:var(--work-tx)}
#tz-app .bw .bi{flex:1;min-width:0}
#tz-app .bw .bi b{display:block;font-size:16px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tz-app .bw .bi small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;margin-top:1px;font-size:12.5px;line-height:1.3;color:var(--mu);font-weight:600;white-space:normal;overflow:hidden}
#tz-app .bw .dots{display:flex;gap:3px;flex:none}
#tz-app .bw .dots i{width:9px;height:20px;border-radius:4px;background:var(--night);box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}
#tz-app .bw .dots i.s2{background:var(--work)}
#tz-app .bw .dots i.s1{background:var(--fringe)}
#root #tz-app .copyb{width:100%;height:50px;margin-top:12px;border-radius:25px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);display:flex;align-items:center;justify-content:center;gap:8px;font-weight:750;font-size:15px;color:var(--tx)}
#root #tz-app .copyb .ic{color:var(--ac)}
#tz-app .foot{margin:16px 8px 0;text-align:center;font-size:12px;color:var(--mu);line-height:1.45}
/* time bar */
#tz-app .bar{flex:none;display:flex;align-items:flex-start;gap:10px;padding:10px 16px max(12px,env(safe-area-inset-bottom));background:var(--sf);border-top:1px solid var(--hair);box-shadow:0 -8px 24px -18px rgba(20,30,80,.35)}
#root #tz-app .nowb{width:52px;height:46px;border-radius:16px;background:var(--sf2);color:var(--tx);font-size:13px;font-weight:800;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;flex:none}
#root #tz-app .nowb .ic{width:16px;height:16px}
#root #tz-app .nowb.on{background:var(--ac-soft);color:var(--ac)}
#tz-app .rib{flex:1;min-width:0}
#tz-app .ribt{position:relative;height:46px;border-radius:14px;touch-action:none;cursor:grab}
#tz-app .ribt .heat{position:absolute;inset:0;border-radius:14px;overflow:hidden;background:var(--night)}
#tz-app .ribt .heat i{position:absolute;top:5px;bottom:0}
#tz-app .ribt .heat i.all{top:0;filter:saturate(1.25) brightness(1.06)}
#tz-app .thumb{position:absolute;top:-4px;bottom:-4px;border-radius:10px;border:3px solid var(--ac);background:rgba(240,83,47,.16);box-shadow:0 4px 14px -4px rgba(240,83,47,.7),inset 0 0 0 1px rgba(255,255,255,.5);pointer-events:none;min-width:12px}
#tz-app .thumb::after{content:"";position:absolute;left:50%;top:50%;width:3px;height:16px;margin:-8px 0 0 -1.5px;border-radius:2px;background:#fff;box-shadow:0 0 0 1px rgba(240,83,47,.4)}
#tz-app .ribl{position:relative;height:15px;margin-top:4px;font-size:10.5px;font-weight:750;color:var(--mu)}
#tz-app .ribl span{position:absolute;top:0;transform:translateX(-50%);white-space:nowrap}
#tz-app .ribl span:first-child{transform:none}
/* skeleton + error */
#tz-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:tz-sh 1.2s linear infinite;border-radius:16px}
@keyframes tz-sh{from{background-position:200% 0}to{background-position:-200% 0}}
#tz-app .err{margin-top:12px;padding:26px 20px;text-align:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:24px}
#tz-app .err b{display:block;font-size:18px;font-weight:800}
#tz-app .err p{color:var(--mu);margin:6px 0 16px}
#root #tz-app .err button{height:48px;padding:0 26px;border-radius:24px;background:var(--ac);color:#fff;font-weight:800}
/* sheet */
#tz-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #tz-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#tz-app .layer.show{display:block}
#tz-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#tz-app .layer.open .scrim{opacity:1}
#root #tz-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:28px 28px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#root #tz-app .layer.open .panel{transform:translateY(0)}
#root #tz-app .panel.drag{transition:none}
#tz-app .grab{height:26px;display:grid;place-items:center;touch-action:none;flex:none}
#tz-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#tz-app .shd{display:flex;align-items:center;justify-content:space-between;padding:0 18px 8px;gap:10px;touch-action:none;flex:none}
#tz-app .shd b{font-size:20px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #tz-app .shd button{width:36px;height:36px;border-radius:18px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none}
#tz-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain;min-height:0}
#tz-app .srch{position:relative}
#tz-app .srch .ic{position:absolute;left:14px;top:15px;color:var(--mu)}
#tz-app input.in{width:100%;height:50px;border:1.5px solid var(--hair);border-radius:16px;padding:0 14px;background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:650;outline:0;user-select:text;-webkit-user-select:text}
#tz-app .srch input.in{padding-left:42px}
#tz-app input.in:focus{border-color:var(--ac)}
#tz-app textarea.cp{width:100%;min-height:150px;border:1.5px solid var(--hair);border-radius:16px;padding:12px 14px;background:var(--bg);color:var(--tx);font:inherit;font-size:16px!important;line-height:1.45;user-select:text;-webkit-user-select:text;resize:none}
#tz-app .lbl{margin:16px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#tz-app .res{display:flex;flex-direction:column}
#root #tz-app .rs{display:flex;align-items:center;gap:12px;width:100%;min-height:58px;padding:8px 2px;text-align:left;border-bottom:1px solid var(--hair)}
#tz-app .rs .gl{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;background:var(--sf2);color:var(--mu);flex:none}
#tz-app .rs .gl .ic{width:18px;height:18px}
#tz-app .rs .ri{flex:1;min-width:0}
#tz-app .rs .ri b{display:block;font-size:16px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tz-app .rs .ri small{display:block;font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tz-app .rs .rt{text-align:right;flex:none}
#tz-app .rs .rt b{display:block;font-size:15px;font-weight:800}
#tz-app .rs .rt small{display:block;font-size:12px;color:var(--mu);font-weight:650}
#tz-app .rs.added .gl{background:var(--ac-soft);color:var(--ac)}
#tz-app .none{padding:22px 4px;text-align:center;color:var(--mu);font-size:14px}
#tz-app .wrow{display:flex;gap:10px}
#tz-app .stp{flex:1;min-width:0;background:var(--sf2);border-radius:18px;padding:8px 6px 6px;text-align:center}
#tz-app .stp small{display:block;font-size:11.5px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--mu)}
#tz-app .stp div{display:flex;align-items:center;justify-content:space-between;margin-top:4px}
#root #tz-app .stp button{width:38px;height:40px;flex:none;border-radius:13px;background:var(--sf);display:grid;place-items:center;box-shadow:0 1px 3px rgba(0,0,0,.08)}
#tz-app .stp output{flex:1;min-width:0;text-align:center;font-size:15.5px;font-weight:800;white-space:nowrap;letter-spacing:-.01em}
#tz-app .prev{margin-top:10px;display:grid;grid-template-columns:repeat(24,1fr);height:16px;border-radius:6px;overflow:hidden}
#tz-app .prev i{background:var(--night)}
#tz-app .prev i.s1{background:var(--fringe)}
#tz-app .prev i.s2{background:var(--work)}
#tz-app .opts{display:flex;gap:8px;flex-wrap:wrap}
#root #tz-app .opt{height:44px;padding:0 14px;border-radius:22px;background:var(--sf2);font-weight:700;font-size:14.5px;display:flex;align-items:center;gap:6px}
#root #tz-app .opt .ic{width:17px;height:17px}
#tz-app .sact{display:flex;gap:10px;margin-top:22px}
#root #tz-app .sact .del{height:52px;padding:0 18px;border-radius:26px;color:var(--ac);background:var(--ac-soft);font-weight:750;display:flex;align-items:center;gap:6px}
#root #tz-app .sact .save{flex:1;height:52px;border-radius:26px;background:var(--ac);color:#fff;box-shadow:0 8px 20px -10px var(--ac);font-weight:800;font-size:16px}
/* toast */
#tz-app .toast{position:absolute;left:50%;bottom:96px;z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:48px;border-radius:24px;background:#141a3d;color:#eef1ff;font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.28),inset 0 0 0 1px rgba(255,255,255,.09);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#tz-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#tz-app .toast.solo{padding-right:16px}
#tz-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:4px}
#root #tz-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.12);color:#ff9a80;font-weight:800}
/* compact card */
#tz-app.compact .hd,#tz-app.compact .plan,#tz-app.compact .legend,#tz-app.compact .bsec,#tz-app.compact .foot{display:none}
#tz-app.compact .scroll{padding-top:10px}
#tz-app.compact .hero{padding:10px 12px 10px 16px;border-radius:20px}
#tz-app.compact .big{font-size:30px}
#tz-app.compact .ring{width:54px;height:54px}
#tz-app.compact .ring svg{width:54px;height:54px}
#tz-app.compact .ring b{font-size:14px}
#tz-app.compact .ring b small{display:none}
#tz-app.compact .verdict{display:none}
#tz-app.compact .zones{margin-top:10px}
#tz-app.compact .bar{padding-top:8px;padding-bottom:10px}
@media (max-width:374px){#root #tz-app .vbest{width:40px;padding:0;justify-content:center}#root #tz-app .vbest span{display:none}#tz-app .verdict{gap:8px}}
#tz-app.compact .ribl{display:none}
#tz-app.compact .ex,#tz-app.compact .days,#tz-app.compact .zn small,#tz-app.compact .zt small{display:none}
#tz-app.compact .zr{padding:8px 12px 9px}
#tz-app.compact .zh{min-height:0;margin-bottom:5px;align-items:center}
#tz-app.compact .zn b{font-size:15px}
#tz-app.compact .zt b{font-size:16px}
#tz-app.compact .strip{height:20px;border-radius:7px}
#tz-app.compact .strip i{font-size:9px}
@media (prefers-reduced-motion: reduce){#tz-app *{animation-duration:1ms!important;animation-delay:0ms!important;transition-duration:1ms!important}}
</style>
<div class="scroll"></div>
<div class="bar" hidden></div>
<div class="layer" role="dialog" aria-modal="true"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="shd"><b></b><button data-s="close" aria-label="Close">${ic(I.x)}</button></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); if (loaded) renderAll(false) }) || (() => {}))

  const scroller = app.querySelector('.scroll')
  const bar = app.querySelector('.bar')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const stitle = app.querySelector('.shd b')
  const toastEl = app.querySelector('.toast')

  // ───────────────────────── state ─────────────────────────
  const zones = new Map()
  let loaded = false
  let dur = DURS.includes(ctx.state?.dur) ? ctx.state.dur : 60
  let dayK = 0 // days from today in the home city
  let live = true // the bar follows the current time
  let selMin = 0 // minutes since home midnight of the selected day
  let win = { start: 0, wd: '' } // selected day window
  let bestCache = null
  let lastAll = null
  const setPref = (p) => { try { ctx.setState?.(p) } catch {} }
  const put = (k, v) => Promise.resolve().then(() => ctx.store.put(k, v)).catch(() => { toast('Couldn’t save — check your connection') })
  const del = (k) => Promise.resolve().then(() => ctx.store.delete(k)).catch(() => { toast('Couldn’t delete — check your connection') })

  const list = () => {
    const a = [...zones.values()].sort((x, y) => (x.order ?? 0) - (y.order ?? 0))
    const h = a.find((z) => z.home) || a[0]
    return h ? [h, ...a.filter((z) => z !== h)] : []
  }
  const home = () => list()[0]
  const hasSample = () => [...zones.values()].some((z) => z.sample)

  function mkZone(c, extra = {}) {
    const order = Math.max(0, ...[...zones.values()].map((z) => z.order ?? 0)) + 1
    return { id: uid(), tz: c.tz, name: c.name, country: c.country || '', ws: 9, we: 17, home: false, order, ...extra }
  }
  function pickExamples(n) {
    const used = new Set([...zones.values()].map((z) => z.tz))
    const now = Date.now()
    const offs = new Set([...zones.values()].map((z) => off(z.tz, now)))
    const out = []
    for (const nm of EXAMPLES) {
      const c = CITIES.find((x) => x.name === nm)
      if (!c || used.has(c.tz) || offs.has(off(c.tz, now))) continue
      out.push(c); used.add(c.tz); offs.add(off(c.tz, now))
      if (out.length >= n) break
    }
    return out
  }

  // ───────────────────────── load ─────────────────────────
  function skeleton() {
    bar.hidden = true
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">Time zones</div><h1 class="ttl">Plan a call</h1></div></div>
      <div class="sk" style="height:150px;border-radius:26px"></div>
      <div class="sk" style="height:46px;margin-top:12px;border-radius:23px"></div>
      <div class="sk" style="height:320px;margin-top:12px;border-radius:24px"></div>`
  }
  async function load() {
    skeleton()
    let rows
    try {
      rows = await ctx.store.list()
    } catch (e) {
      bar.hidden = true
      scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">Time zones</div><h1 class="ttl">Plan a call</h1></div></div><div class="err"><b>Couldn’t load your cities</b><p>${esc(e?.message || 'Something went wrong.')}</p><button data-act="retry">Retry</button></div>`
      return
    }
    zones.clear()
    let seeded = false
    for (const r of rows || []) {
      if (r.key === 'meta') seeded = !!r.value?.seeded
      else if (r.key.startsWith('zone:') && r.value && isTz(r.value.tz)) zones.set(r.value.id, { ws: 9, we: 17, ...r.value })
    }
    if (!zones.size) {
      // first launch (or every city removed elsewhere): the device's own city is home
      const c = tzCity(deviceTz) || { name: tzName(deviceTz), country: '', tz: deviceTz }
      const h = mkZone(c, { home: true, order: 0 })
      zones.set(h.id, h); put('zone:' + h.id, h)
      if (!seeded) {
        pickExamples(3).forEach((ex) => { const z = mkZone(ex, { sample: true }); zones.set(z.id, z); put('zone:' + z.id, z) })
        put('meta', { seeded: true })
      }
    }
    loaded = true
    goNow(false)
    renderAll(true)
  }

  // ───────────────────────── selection ─────────────────────────
  function homeToday() { const h = home(); return local(h.tz, Date.now()) }
  function computeWin() {
    const h = home()
    const t0 = homeToday()
    const d = new Date(Date.UTC(t0.getUTCFullYear(), t0.getUTCMonth(), t0.getUTCDate() + dayK))
    win.start = midnight(h.tz, d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
    win.date = d
    bestCache = null
  }
  const selT = () => win.start + selMin * MIN
  function goNow(render = true) {
    live = true
    dayK = 0
    computeWin()
    selMin = Math.max(0, Math.min(1439, Math.floor((Date.now() - win.start) / MIN)))
    if (render) renderAll(false)
  }

  // best windows for the selected day and meeting length
  function best() {
    if (bestCache) return bestCache
    const zs = list()
    const slots = []
    for (let s = 0; s + dur <= 1440; s += 15) {
      const t = win.start + s * MIN
      const st = zs.map((z) => meetStatus(z, t, dur))
      slots.push({ s, st, score: st.reduce((a, b) => a + b, 0), work: st.filter((x) => x === 2).length })
    }
    // runs of consecutive slots sharing the same score
    const runs = []
    for (const sl of slots) {
      const last = runs[runs.length - 1]
      if (last && last.score === sl.score && last.e === sl.s - 15) { last.e = sl.s; continue }
      runs.push({ score: sl.score, work: sl.work, b: sl.s, e: sl.s, st: sl.st })
    }
    runs.sort((a, b) => b.score - a.score || (b.e - b.b) - (a.e - a.b) || a.b - b.b)
    // keep windows distinct: skip a run whose start falls inside a call already suggested
    const out = []
    for (const r of runs) {
      if (r.score <= 0) continue
      if (out.some((p) => r.e >= p.b && r.b < p.e + dur)) continue
      out.push(r)
      if (out.length >= 3) break
    }
    bestCache = { out, max: zs.length * 2, slots }
    return bestCache
  }

  // ───────────────────────── render ─────────────────────────
  let geo = { left: 14, w: 300 }
  function renderAll(stagger) {
    if (!loaded) return
    computeWin()
    const zs = list()
    const h = zs[0]
    const t = selT()
    const showDay = dayK === 0 ? 'Today' : dayK === 1 ? 'Tomorrow' : dayK === -1 ? 'Yesterday' : fDate.format(win.date)
    const sub = Math.abs(dayK) <= 1 ? fDate.format(win.date).replace(/^\w+, /, '') : ''
    const single = zs.length < 2
    scroller.innerHTML = `
<div class="hd"><div class="t"><div class="eyebrow">Time zones</div><h1 class="ttl">Plan a call</h1></div>
  <div class="fmt" role="group" aria-label="Clock format"><button data-fmt="12" class="${h24 ? '' : 'on'}">12h</button><button data-fmt="24" class="${h24 ? 'on' : ''}">24h</button></div>
  <button class="add" data-act="add" aria-label="Add a city">${ic(I.plus)}</button></div>
<div class="hero">
  <div class="htop"><span class="hk">${esc(h.name)} · your time</span><span class="live" ${live ? '' : 'hidden'}><i></i>NOW</span></div>
  <div class="hmain"><div class="l"><div class="big" data-big></div><div class="rng" data-rng></div></div>
    <div class="ring" ${single ? 'hidden' : ''}><svg viewBox="0 0 80 80" data-ring></svg><b data-ringt></b></div></div>
  <div class="verdict" data-verdict ${single ? 'hidden' : ''}><span class="vi"></span><span class="vt"><b></b><small></small></span><button class="vbest" data-act="best" aria-label="Jump to the best time">${ic(I.spark)}<span>Best</span></button></div>
</div>
<div class="plan">
  <div class="daynav"><button class="ar" data-day="-1" aria-label="Previous day" ${dayK <= -1 ? 'disabled' : ''}>${ic(I.left)}</button><button class="dl" data-act="today">${esc(showDay)}${sub ? `<small>${esc(sub)}</small>` : ''}</button><button class="ar" data-day="1" aria-label="Next day" ${dayK >= 13 ? 'disabled' : ''}>${ic(I.right)}</button></div>
  <button class="durb" data-act="dur" aria-label="Meeting length">${ic(I.clock)}${durTxt(dur)}</button>
</div>
<div class="zones" data-zones>
  ${hasSample() ? `<div class="ex"><span>Showing example cities</span><button data-act="clear-ex">Clear</button></div>` : ''}
  ${zs.map((z, i) => rowHtml(z, i, stagger)).join('')}
  ${single ? startHtml() : ''}
  <div class="nowl" hidden></div><div class="band"></div>
</div>
<div class="legend"><span><i class="s2"></i>Working</span><span><i class="s1"></i>Early · evening</span><span><i></i>Night</span></div>
<div class="bsec" ${single ? 'hidden' : ''}>
  <div class="row-l"><h2>Best times</h2><span>${esc(fDate.format(win.date))} · ${durTxt(dur)}</span></div>
  <div class="best" data-best></div>
  <button class="copyb" data-act="copy">${ic(I.copy)}Copy times for this call</button>
</div>
<div class="foot">Tap a city to set its workday or make it home.<br>Offsets come from your device’s time-zone database, daylight saving included.</div>`
    renderBar()
    bar.hidden = false
    renderBest()
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => { raf = 0; measure(); update(false) })
    measure()
    update(false)
  }

  function rowHtml(z, i, stagger) {
    const cells = []
    const days = []
    const h = home()
    const sparse = (app.clientWidth || 390) - 60 < 24 * 18
    for (let k = 0; k < 24; k++) {
      const cs = win.start + k * HOUR
      const mid = minOfDay(z.tz, cs + 30 * MIN)
      const s0 = minOfDay(z.tz, cs)
      const crosses = k > 0 && minOfDay(z.tz, cs - 1) > s0 && s0 < 60
      const hr = Math.round((mid - 30) / 60 + 24) % 24
      const lab = sparse && hr % 2 ? '' : h24 ? hr : hr % 12 || 12
      cells.push(`<i class="s${status(z, mid)}${crosses ? ' mid' : ''}">${lab}</i>`)
      // local midnight inside this hour
      const ce = cs + HOUR
      const sm = minOfDay(z.tz, cs), em = minOfDay(z.tz, ce)
      if (em < sm || (em === 0 && k < 23)) {
        const tm = cs + (1440 - sm) * MIN
        if (tm > win.start && tm < win.start + DAY) days.push({ f: (tm - win.start) / DAY, d: local(z.tz, tm + MIN) })
      }
    }
    const d0 = local(z.tz, win.start)
    const labs = []
    if (!days.length || days[0].f > 0.16) labs.push(`<span style="left:0">${esc(wdD(d0))}</span>`)
    for (const d of days) labs.push(`<span class="${d.f > 0.84 ? 'r' : ''}" style="left:${(d.f * 100).toFixed(2)}%">${esc(wdD(d.d))}</span>`)
    const t = win.start + 12 * HOUR
    const df = off(z.tz, t) - off(h.tz, t)
    const meta = z === h ? `${abbr(z.tz, t)} · home` : `${abbr(z.tz, t)} · ${diffTxt(df)}`
    return `<div class="zr" data-zone="${esc(z.id)}" style="--i:${stagger ? i : 0};${stagger ? '' : 'animation-duration:1ms'}">
  <div class="zh" data-edit="${esc(z.id)}"><div class="zn"><b>${z === h ? ic(I.home) : ''}<span>${esc(z.name)}</span></b><small>${esc(meta)}${z.sample ? ' · example' : ''}</small></div>
  <div class="zt"><b data-zt></b><small data-zs><i></i><span></span></small></div></div>
  <div class="strip">${cells.join('')}</div>
  <div class="days">${labs.join('')}</div>
</div>`
  }
  function startHtml() {
    const have = new Set([...zones.values()].map((z) => z.tz))
    const chips = POPULAR.map((n) => CITIES.find((c) => c.name === n)).filter((c) => c && !have.has(c.tz)).slice(0, 8)
    return `<div class="startp"><b>Who are you calling?</b><p>Add the cities of the people you meet with.</p>
      <div class="chips">${chips.map((c) => `<button class="chip" data-quick="${esc(c.name)}">${esc(c.name)}</button>`).join('')}</div>
      <button class="tryb" data-act="example">${ic(I.spark)}Try an example</button></div>`
  }

  function renderBar() {
    const zs = list()
    const segs = []
    for (let s = 0; s < 1440; s += 15) {
      const t = win.start + s * MIN
      const st = zs.map((z) => status(z, minOfDay(z.tz, t)))
      const w = st.filter((x) => x === 2).length / zs.length * 100
      const f = w + st.filter((x) => x === 1).length / zs.length * 100
      const all = zs.length > 1 && w >= 99.9
      segs.push(`<i class="${all ? 'all' : ''}" style="left:${(s / 14.4).toFixed(3)}%;width:${(15 / 14.4 + 0.06).toFixed(3)}%;background:linear-gradient(to top,var(--work) 0 ${w.toFixed(1)}%,var(--fringe) ${w.toFixed(1)}% ${f.toFixed(1)}%,transparent ${f.toFixed(1)}%)"></i>`)
    }
    const labs = [0, 6, 12, 18].map((h, i) => `<span style="left:${i * 25}%">${hourLabel(h)}</span>`).join('') + `<span style="left:100%;transform:translateX(-100%)">${hourLabel(0)}</span>`
    bar.innerHTML = `<button class="nowb ${live ? 'on' : ''}" data-act="now" aria-label="Back to now">${ic(I.clock)}Now</button>
<div class="rib"><div class="ribt" data-rib aria-label="Drag to choose the call time" role="slider" aria-valuemin="0" aria-valuemax="1440" tabindex="0"><div class="heat">${segs.join('')}</div><div class="thumb"></div></div><div class="ribl">${labs}</div></div>`
  }

  function renderBest() {
    const box = scroller.querySelector('[data-best]')
    if (!box) return
    const b = best()
    const zs = list()
    if (!b.out.length) { box.innerHTML = `<div class="none">No time works for everyone on this day.</div>`; return }
    box.innerHTML = b.out.map((r, i) => {
      const a = r.b, e = r.e + dur
      const all = r.work === zs.length
      const bad = zs.map((z, j) => ({ z, s: r.st[j] })).filter((x) => x.s < 2)
      const why = all ? `Working hours for all ${zs.length}` : `${r.work} of ${zs.length} working · ${bad.slice(0, 2).map((x) => `${x.z.name} ${x.s === 1 ? (minOfDay(x.z.tz, win.start + a * MIN) / 60 < x.z.ws ? 'early' : 'evening') : 'asleep'}`).join(', ')}`
      return `<button class="bw ${i === 0 ? 'top' : ''}" data-jump="${a}" style="--i:${i}"><span class="rk">${i + 1}</span><span class="bi"><b>${esc(range(a, e))}</b><small>${esc(why)}</small></span><span class="dots">${r.st.map((s) => `<i class="s${s}"></i>`).join('')}</span></button>`
    }).join('')
  }

  function measure() {
    const zc = scroller.querySelector('[data-zones]')
    const st = zc?.querySelector('.strip')
    if (!zc || !st) return
    const a = zc.getBoundingClientRect(), b = st.getBoundingClientRect()
    if (b.width > 0) geo = { left: b.left - a.left, w: b.width }
  }

  // cheap per-frame update while dragging: positions + texts
  function update(anim) {
    if (!loaded) return
    const zs = list()
    const h = zs[0]
    const t = selT()
    const hd = local(h.tz, t)
    const hmin = hd.getUTCHours() * 60 + hd.getUTCMinutes()
    // hero
    const big = scroller.querySelector('[data-big]')
    if (big) {
      const s = hm(hmin)
      big.innerHTML = h24 ? esc(s) : `${esc(s.slice(0, -3))}<small>${s.slice(-2)}</small>`
      scroller.querySelector('[data-rng]').innerHTML = `to <b>${esc(hm(hmin + dur))}</b> · ${esc(fDate.format(hd))}`
    }
    const sts = zs.map((z) => meetStatus(z, t, dur))
    const nWork = sts.filter((s) => s === 2).length
    const ring = scroller.querySelector('[data-ring]')
    if (ring && zs.length > 1) {
      const C = 2 * Math.PI * 34, gap = zs.length > 1 ? 4 : 0, seg = C / zs.length
      ring.innerHTML = `<circle cx="40" cy="40" r="34" fill="none" stroke="var(--sf2)" stroke-width="8"/>` + sts.map((s, i) => `<circle cx="40" cy="40" r="34" fill="none" stroke="${s === 2 ? P.work : s === 1 ? P.fringe : P.night}" stroke-width="8" stroke-linecap="butt" stroke-dasharray="${Math.max(1, seg - gap).toFixed(2)} ${(C - seg + gap).toFixed(2)}" stroke-dashoffset="${(-i * seg).toFixed(2)}"/>`).join('')
      scroller.querySelector('[data-ringt]').innerHTML = `<span>${nWork}/${zs.length}<small>in hours</small></span>`
    }
    const v = scroller.querySelector('[data-verdict]')
    if (v && zs.length > 1) {
      const all = nWork === zs.length
      const bad = zs.map((z, i) => ({ z, s: sts[i] })).filter((x) => x.s < 2).sort((a, b) => a.s - b.s)
      v.className = 'verdict ' + (all ? 'ok' : bad[0].s === 1 ? 'mid' : 'no')
      v.querySelector('.vi').innerHTML = ic(all ? I.check : bad[0].s === 1 ? I.clock : I.moon)
      v.querySelector('.vt b').textContent = all ? 'Working hours for everyone' : `${nWork} of ${zs.length} in working hours`
      v.querySelector('.vt small').textContent = all ? `${zs.length} cities · ${durTxt(dur)} call` : bad.slice(0, 2).map((x) => `${x.z.name} ${hm(minOfDay(x.z.tz, t))} · ${x.s === 1 ? statusName(x.z, minOfDay(x.z.tz, t)).toLowerCase() : 'asleep'}`).join(', ')
      if (all && lastAll === false) {
        if (!reduced) { v.classList.remove('pop'); void v.offsetWidth; v.classList.add('pop') }
        try { if (dragging) navigator.vibrate?.(8) } catch {}
      }
      lastAll = all
      const b = best().out[0]
      scroller.querySelector('[data-act=best]').hidden = all && b && b.work === zs.length && selMin >= b.b && selMin <= b.e
    }
    // rows
    const hk = dayKey(hd)
    for (const z of zs) {
      const row = scroller.querySelector(`.zr[data-zone="${CSS.escape(z.id)}"]`)
      if (!row) continue
      const d = local(z.tz, t)
      const m = d.getUTCHours() * 60 + d.getUTCMinutes()
      const k = dayKey(d)
      const tag = k !== hk ? `<em>${esc(fWd.format(d))}</em>` : ''
      row.querySelector('[data-zt]').innerHTML = tag + esc(hm(m))
      const s = status(z, m)
      const zsEl = row.querySelector('[data-zs]')
      zsEl.className = 's' + s
      zsEl.querySelector('span').textContent = statusName(z, m)
    }
    // band + now line
    const zc = scroller.querySelector('[data-zones]')
    const band = zc?.querySelector('.band')
    if (band) {
      band.classList.toggle('anim', !!anim && !reduced)
      band.style.left = (geo.left + (selMin / 1440) * geo.w) + 'px'
      band.style.width = Math.max(3, (dur / 1440) * geo.w) + 'px'
      const nl = zc.querySelector('.nowl')
      const nf = (Date.now() - win.start) / DAY
      nl.hidden = live || nf < 0 || nf > 1
      nl.style.left = (geo.left + nf * geo.w) + 'px'
    }
    const th = bar.querySelector('.thumb')
    if (th) {
      th.classList.toggle('anim', !!anim && !reduced)
      th.style.left = `calc(${(selMin / 14.4).toFixed(3)}% - 3px)`
      th.style.width = `calc(${(dur / 14.4).toFixed(3)}% + 6px)`
      bar.querySelector('[data-rib]').setAttribute('aria-valuenow', String(selMin))
      bar.querySelector('[data-rib]').setAttribute('aria-valuetext', hm(hmin))
    }
    bar.querySelector('.nowb')?.classList.toggle('on', live)
    const lv = scroller.querySelector('.live')
    if (lv) lv.hidden = !live
    scroller.querySelectorAll('.bw').forEach((el) => {
      const a = +el.dataset.jump
      const r = best().out.find((x) => x.b === a)
      el.classList.toggle('on', !!r && selMin >= r.b && selMin <= r.e)
    })
  }

  // ───────────────────────── scrubbing ─────────────────────────
  let dragging = false, raf = 0, pending = null
  function setMin(m, anim) {
    m = Math.max(0, Math.min(1440 - 15, m))
    if (m === selMin && !live) return
    selMin = m
    if (live) { live = false }
    if (anim) update(true)
    else if (!raf) raf = requestAnimationFrame(() => { raf = 0; update(false) })
  }
  const snap = (m) => Math.round(m / 15) * 15
  const fracX = (x, el) => { const r = el.getBoundingClientRect(); return (x - r.left) / Math.max(1, r.width) }

  // strips: horizontal drag scrubs, vertical drag scrolls (touch-action: pan-y), tap jumps
  let sp = null, dragEndAt = 0
  scroller.addEventListener('pointerdown', (e) => {
    const zc = e.target.closest('[data-zones]')
    if (!zc || e.target.closest('.ex') || e.target.closest('.startp')) return
    sp = { id: e.pointerId, x: e.clientX, y: e.clientY, zc, moved: false, target: e.target }
  })
  scroller.addEventListener('pointermove', (e) => {
    if (!sp || e.pointerId !== sp.id) return
    const dx = e.clientX - sp.x, dy = e.clientY - sp.y
    if (!sp.moved) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { sp = null; return }
      if (Math.abs(dx) > 8) { sp.moved = true; dragging = true; try { sp.zc.setPointerCapture(e.pointerId) } catch {} } else return
    }
    const st = sp.zc.querySelector('.strip')
    if (st) setMin(snap(fracX(e.clientX, st) * 1440 - dur / 2), false)
  })
  const endScrub = (e) => {
    if (!sp || e.pointerId !== sp.id) return
    const s = sp
    sp = null
    dragging = false
    if (s.moved || e.type === 'pointercancel') { dragEndAt = performance.now(); renderBestMarks(); return }
    const strip = s.target.closest('.strip, .days')
    if (strip) { const st = s.zc.querySelector('.strip'); setMin(snap(fracX(e.clientX, st) * 1440 - dur / 2), true); renderBestMarks() }
  }
  scroller.addEventListener('pointerup', endScrub)
  scroller.addEventListener('pointercancel', endScrub)
  const renderBestMarks = () => { bar.querySelector('.nowb')?.classList.toggle('on', live) }

  // the overlap ribbon: grab anywhere, the thumb centres on the finger
  let rp = null
  bar.addEventListener('pointerdown', (e) => {
    const rib = e.target.closest('[data-rib]')
    if (!rib) return
    rp = e.pointerId
    dragging = true
    try { rib.setPointerCapture(e.pointerId) } catch {}
    setMin(snap(fracX(e.clientX, rib) * 1440 - dur / 2), true)
    e.preventDefault()
  })
  bar.addEventListener('pointermove', (e) => {
    if (rp !== e.pointerId) return
    const rib = bar.querySelector('[data-rib]')
    setMin(snap(fracX(e.clientX, rib) * 1440 - dur / 2), false)
  })
  const endRib = (e) => { if (rp === e.pointerId) { rp = null; dragging = false } }
  bar.addEventListener('pointerup', endRib)
  bar.addEventListener('pointercancel', endRib)
  bar.addEventListener('keydown', (e) => {
    if (!e.target.closest('[data-rib]')) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setMin(snap(selMin) + (e.key === 'ArrowLeft' ? -15 : 15), true) }
  })
  bar.addEventListener('click', (e) => { if (e.target.closest('[data-act=now]')) { goNow(true) } })

  // ───────────────────────── actions ─────────────────────────
  app.addEventListener('click', (e) => {
    // edit opens on click (not pointerup) so the tap's own click can't land on the new scrim
    const ed = e.target.closest('[data-edit]')
    if (ed && performance.now() - dragEndAt > 350) return void openEdit(ed.dataset.edit)
    const b = e.target.closest('button')
    if (!b || !app.contains(b) || bar.contains(b)) return
    const act = b.dataset.act
    if (act === 'retry') return void load()
    if (b.dataset.fmt) { h24 = b.dataset.fmt === '24'; setPref({ h24 }); renderAll(false); return }
    if (b.dataset.day) {
      const k = Math.max(-1, Math.min(13, dayK + +b.dataset.day))
      if (k === dayK) return
      dayK = k; live = false; renderAll(false); return
    }
    if (b.dataset.jump != null) { setMin(+b.dataset.jump, true); scroller.querySelector('.hero')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }); return }
    if (b.dataset.quick) { addCity(CITIES.find((c) => c.name === b.dataset.quick)); return }
    if (b.dataset.add != null) { addCity(results[+b.dataset.add]); return }
    if (b.dataset.s) return void sheetAct(b.dataset.s, b)
    if (act === 'today') { if (dayK !== 0) { dayK = 0; renderAll(false) } else goNow(true); return }
    if (act === 'dur') { dur = DURS[(DURS.indexOf(dur) + 1) % DURS.length]; setPref({ dur }); bestCache = null; renderAll(false); toast(`Call length · ${durTxt(dur)}`); return }
    if (act === 'best') {
      const r = best().out[0]
      if (r) { setMin(r.b, true); toast(r.work === list().length ? 'Jumped to the best time for everyone' : 'Closest to working hours for everyone') }
      return
    }
    if (act === 'add') return void openAdd()
    if (act === 'clear-ex') return void clearExamples()
    if (act === 'example') return void addExamples()
    if (act === 'copy') return void copyTimes()
    if (act === 'undo') { const f = undoFn; hideToast(); f?.(); return }
  })

  function addCity(c) {
    if (!c) return
    if ([...zones.values()].some((z) => z.tz === c.tz && z.name === c.name)) { toast(`${c.name} is already on your list`); return }
    if (zones.size >= 12) { toast('Up to 12 cities'); return }
    const z = mkZone(c)
    zones.set(z.id, z)
    put('zone:' + z.id, z)
    bestCache = null
    closeSheet()
    renderAll(false)
    toast(`Added ${c.name}`)
    setTimeout(() => {
      const row = scroller.querySelector(`.zr[data-zone="${CSS.escape(z.id)}"]`)
      if (row) { row.classList.add('flash'); row.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' }) }
    }, 60)
  }
  function addExamples() {
    const ex = pickExamples(3)
    ex.forEach((c) => { const z = mkZone(c, { sample: true }); zones.set(z.id, z); put('zone:' + z.id, z) })
    bestCache = null
    renderAll(true)
    toast(`Added ${ex.length} example cities`)
  }
  function clearExamples() {
    const gone = [...zones.values()].filter((z) => z.sample)
    let promoted = null
    if (gone.some((z) => z.home)) {
      const keep = [...zones.values()].filter((z) => !z.sample).sort((a, b) => a.order - b.order)[0]
      if (keep) { keep.home = true; promoted = keep; put('zone:' + keep.id, keep) } else return toast('Add a city of your own first')
    }
    gone.forEach((z) => { zones.delete(z.id); del('zone:' + z.id) })
    bestCache = null
    renderAll(false)
    toast('Examples cleared', () => {
      if (promoted) { promoted.home = false; put('zone:' + promoted.id, promoted) }
      gone.forEach((z) => { zones.set(z.id, z); put('zone:' + z.id, z) })
      renderAll(false)
    })
  }

  async function copyTimes() {
    const zs = list()
    const t = selT()
    const h = zs[0]
    const hd = local(h.tz, t)
    const lines = [`Call · ${fDate.format(hd)} · ${durTxt(dur)}`]
    for (const z of zs) {
      const d = local(z.tz, t)
      const m = d.getUTCHours() * 60 + d.getUTCMinutes()
      lines.push(`${z.name} — ${range(m, m + dur)}${dayKey(d) !== dayKey(hd) ? ` (${fWd.format(d)})` : ''}`)
    }
    const text = lines.join('\n')
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard')
      await Promise.race([navigator.clipboard.writeText(text), new Promise((_, rj) => setTimeout(() => rj(new Error('timeout')), 1500))])
      toast(`Copied times for ${zs.length} cities`)
    } catch {
      openSheet('Copy times', `<div class="lbl" style="margin-top:4px">Select and copy</div><textarea class="cp" readonly>${esc(text)}</textarea><div class="sact"><button class="save" data-s="close">Done</button></div>`, { kind: 'copy' })
      setTimeout(() => { const ta = sbody.querySelector('textarea'); try { ta.focus(); ta.select() } catch {} }, 360)
    }
  }

  // ───────────────────────── sheets ─────────────────────────
  let sheet = null, closeT = 0, results = []
  function openSheet(title, html, s) {
    clearTimeout(closeT)
    sheet = s
    stitle.textContent = title
    sbody.innerHTML = html
    sbody.scrollTop = 0
    panel.style.transform = ''
    layer.classList.add('show')
    void layer.offsetWidth
    layer.classList.add('open')
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    try { document.activeElement?.blur?.() } catch {}
    layer.classList.remove('open')
    panel.style.transform = ''
    sheet = null
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, reduced ? 0 : 340)
  }
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  layer.querySelector('[data-s=close]').addEventListener('click', (e) => { e.stopPropagation(); closeSheet() })
  // swipe down on the grab bar or the title to dismiss
  let sd = null
  for (const h of [layer.querySelector('.grab'), layer.querySelector('.shd')]) {
    h.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; sd = { id: e.pointerId, y: e.clientY, t: performance.now() }; panel.classList.add('drag'); try { h.setPointerCapture(e.pointerId) } catch {} })
    h.addEventListener('pointermove', (e) => { if (!sd || sd.id !== e.pointerId) return; panel.style.transform = `translateY(${Math.max(0, e.clientY - sd.y)}px)` })
    const up = (e) => {
      if (!sd || sd.id !== e.pointerId) return
      const dy = e.clientY - sd.y, v = dy / Math.max(1, performance.now() - sd.t)
      sd = null
      panel.classList.remove('drag')
      if (dy > 110 || (dy > 30 && v > 0.6)) closeSheet()
      else panel.style.transform = ''
    }
    h.addEventListener('pointerup', up)
    h.addEventListener('pointercancel', up)
  }

  function cityRow(c, i) {
    const h = home()
    const now = Date.now()
    const d = local(c.tz, now)
    const df = off(c.tz, now) - off(h.tz, now)
    const added = [...zones.values()].some((z) => z.tz === c.tz && z.name === c.name)
    return `<button class="rs ${added ? 'added' : ''}" data-add="${i}" ${added ? 'disabled' : ''}><span class="gl">${ic(added ? I.check : I.globe)}</span><span class="ri"><b>${esc(c.name)}</b><small>${esc(c.country ? c.country + ' · ' : '')}${esc(abbr(c.tz, now))}</small></span><span class="rt"><b>${esc(hm(d.getUTCHours() * 60 + d.getUTCMinutes()))}</b><small>${esc(diffTxt(df))}</small></span></button>`
  }
  function searchCities(q) {
    const n = norm(q.trim())
    if (!n) return POPULAR.map((p) => CITIES.find((c) => c.name === p)).filter(Boolean)
    const hit = CITIES.filter((c) => norm(c.name).includes(n) || norm(c.country).includes(n) || norm(c.tz).includes(n) || norm(abbr(c.tz, Date.now())) === n)
    hit.sort((a, b) => (norm(b.name).startsWith(n) ? 1 : 0) - (norm(a.name).startsWith(n) ? 1 : 0))
    const extra = IANA.filter((z) => norm(z.replace(/_/g, ' ')).includes(n)).slice(0, 12).map((z) => ({ name: z.split('/').pop().replace(/_/g, ' '), country: z.split('/')[0].replace(/_/g, ' '), tz: z }))
    return [...hit, ...extra].slice(0, 30)
  }
  function paintResults(q) {
    results = searchCities(q)
    const box = sbody.querySelector('.res')
    if (!box) return
    const lbl = sbody.querySelector('[data-rl]')
    if (lbl) lbl.textContent = q.trim() ? `${results.length} match${results.length === 1 ? '' : 'es'}` : 'Popular cities'
    box.innerHTML = results.length ? results.map(cityRow).join('') : `<div class="none">No city or time zone matches “${esc(q)}”.<br>Try a country, or a zone like “Asia/Tokyo”.</div>`
  }
  function openAdd() {
    openSheet('Add a city', `<div class="srch">${ic(I.search)}<input class="in" type="search" inputmode="search" enterkeyhint="go" autocomplete="off" autocapitalize="words" spellcheck="false" placeholder="City, country or time zone" aria-label="Search cities"></div>
      <div class="lbl" data-rl>Popular cities</div><div class="res"></div>`, { kind: 'add' })
    paintResults('')
    const inp = sbody.querySelector('input')
    inp.addEventListener('input', () => paintResults(inp.value))
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      const first = results.findIndex((c) => ![...zones.values()].some((z) => z.tz === c.tz && z.name === c.name))
      if (first >= 0 && inp.value.trim()) addCity(results[first])
    })
  }

  function openEdit(id) {
    const z = zones.get(id)
    if (!z) return
    const isHome = z === home()
    const draft = { name: z.name, ws: z.ws, we: z.we }
    const zs = list()
    const idx = zs.indexOf(z)
    openSheet(z.name, `<div class="lbl" style="margin-top:4px">Label</div>
      <input class="in" data-f="name" maxlength="40" autocomplete="off" value="${esc(z.name)}" aria-label="City label">
      <div class="lbl">Workday · ${esc(abbr(z.tz, Date.now()))}</div>
      <div class="wrow"><div class="stp"><small>Starts</small><div><button data-s="ws-" aria-label="Earlier start">${ic(I.minus)}</button><output data-o="ws"></output><button data-s="ws+" aria-label="Later start">${ic(I.plus)}</button></div></div>
      <div class="stp"><small>Ends</small><div><button data-s="we-" aria-label="Earlier end">${ic(I.minus)}</button><output data-o="we"></output><button data-s="we+" aria-label="Later end">${ic(I.plus)}</button></div></div></div>
      <div class="prev" data-prev></div>
      <div class="lbl">Options</div>
      <div class="opts">${isHome ? '' : `<button class="opt" data-s="home">${ic(I.home)}Make home city</button>`}
        ${idx > 1 ? `<button class="opt" data-s="up">${ic(I.up)}Move up</button>` : ''}${!isHome && idx < zs.length - 1 ? `<button class="opt" data-s="downz">${ic(I.down)}Move down</button>` : ''}</div>
      <div class="sact"><button class="del" data-s="remove" ${zones.size < 2 ? 'disabled' : ''}>${ic(I.trash)}Remove</button><button class="save" data-s="save">Save</button></div>`, { kind: 'edit', id, draft })
    paintDraft()
  }
  function paintDraft() {
    if (sheet?.kind !== 'edit') return
    const d = sheet.draft
    sbody.querySelector('[data-o=ws]').textContent = fmtWork(d.ws)
    sbody.querySelector('[data-o=we]').textContent = fmtWork(d.we)
    const tmp = { ws: d.ws, we: d.we }
    sbody.querySelector('[data-prev]').innerHTML = Array.from({ length: 24 }, (_, h) => `<i class="s${status(tmp, h * 60 + 30)}"></i>`).join('')
  }
  function sheetAct(s) {
    if (s === 'close') return closeSheet()
    if (sheet?.kind !== 'edit') return
    const z = zones.get(sheet.id)
    if (!z) return closeSheet()
    const d = sheet.draft
    if (s === 'ws-') d.ws = Math.max(4, d.ws - 0.5)
    if (s === 'ws+') d.ws = Math.min(d.we - 1, d.ws + 0.5)
    if (s === 'we-') d.we = Math.max(d.ws + 1, d.we - 0.5)
    if (s === 'we+') d.we = Math.min(23.5, d.we + 0.5)
    if (s.startsWith('w')) return paintDraft()
    const nameIn = sbody.querySelector('[data-f=name]')
    if (s === 'save') {
      z.name = (nameIn?.value || '').trim().slice(0, 40) || z.name
      z.ws = d.ws; z.we = d.we
      if (z.sample) delete z.sample
      put('zone:' + z.id, z)
      bestCache = null
      closeSheet(); renderAll(false); toast('Saved')
      return
    }
    if (s === 'home') {
      const old = home()
      if (old) { old.home = false; put('zone:' + old.id, old) }
      z.home = true
      if (z.sample) delete z.sample
      put('zone:' + z.id, z)
      closeSheet(); goNow(false); renderAll(false); toast(`${z.name} is your home city`)
      return
    }
    if (s === 'up' || s === 'downz') {
      const zs = list()
      const i = zs.indexOf(z), j = s === 'up' ? i - 1 : i + 1
      const o = zs[j]
      if (!o || o === zs[0]) return
      const a = z.order ?? 0, b = o.order ?? 0
      z.order = b === a ? b + (s === 'up' ? -0.5 : 0.5) : b
      o.order = a
      put('zone:' + z.id, z); put('zone:' + o.id, o)
      closeSheet(); renderAll(false)
      return
    }
    if (s === 'remove') {
      if (zones.size < 2) return
      const wasHome = z === home()
      zones.delete(z.id); del('zone:' + z.id)
      let promoted = null
      if (wasHome) { promoted = list()[0]; if (promoted) { promoted.home = true; put('zone:' + promoted.id, promoted) } }
      bestCache = null
      closeSheet()
      if (wasHome) goNow(false)
      renderAll(false)
      toast(`${z.name} removed`, () => {
        if (promoted) { promoted.home = false; put('zone:' + promoted.id, promoted) }
        zones.set(z.id, z); put('zone:' + z.id, z)
        if (wasHome) goNow(false)
        renderAll(false)
      })
    }
  }

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    clearTimeout(toastT)
    undoFn = undo || null
    toastEl.querySelector('span').textContent = msg
    toastEl.querySelector('button').hidden = !undo
    toastEl.classList.toggle('solo', !undo)
    toastEl.classList.add('on')
    toastT = setTimeout(hideToast, undo ? 5000 : 2200)
  }
  function hideToast() { clearTimeout(toastT); toastEl.classList.remove('on'); undoFn = null }

  // ───────────────────────── clock, size, lifecycle ─────────────────────────
  let timer = 0
  function tick() {
    if (!loaded) return
    if (live) {
      const before = win.start
      dayK = 0
      computeWin()
      const m = Math.max(0, Math.min(1439, Math.floor((Date.now() - win.start) / MIN)))
      if (win.start !== before) { selMin = m; renderAll(false); return }
      if (m !== selMin) { selMin = m; update(false) }
    } else update(false)
  }
  function startClock() { stopClock(); timer = setInterval(tick, 15000) }
  function stopClock() { clearInterval(timer); timer = 0 }
  cleanups.push(stopClock)
  cleanups.push(() => { cancelAnimationFrame(raf); clearTimeout(toastT); clearTimeout(closeT) })
  cleanups.push(ctx.onPause?.(() => { stopClock() }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { if (!loaded) return; offCache.clear(); tick(); startClock() }) || (() => {}))

  const sizeIt = () => {
    const r = app.getBoundingClientRect()
    const compact = r.height > 0 && r.height < 520
    if (compact !== app.classList.contains('compact')) app.classList.toggle('compact', compact)
    measure(); update(false)
  }
  let ro = null
  try { ro = new ResizeObserver(() => sizeIt()); ro.observe(app) } catch {}
  cleanups.push(() => ro?.disconnect())
  sizeIt()

  await load()
  if (!ctx.paused) startClock()
}
