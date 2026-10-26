// nexow:mobile-ready
// Golden Hour — a light planner for photographers and sunset chasers. For any place it computes,
// on the device, sunrise and sunset, the morning and evening golden hours (sun between −4° and
// +6°), the blue hours (−6° to −4°), every twilight, solar noon and the sun's directions. The hero
// card IS the sky right now at that place (its colours follow the sun's altitude), with the day's
// sun curve drawn across it: drag along it to scrub through the day. Below: the magic-hour
// windows, the day's light timeline, a sun-path compass, day length through the year and the
// week ahead.
//
// STORAGE (ctx.store, one key per place so two devices never clobber each other)
//   place:<id> -> { id, name, sub, lat, lon, tz, order, sample? }   saved places (sample = example)
//   meta       -> { seeded: true }                                  examples are only added once
// ctx.state keeps UI prefs only: sel (selected place id).
// Sun maths are local (SunCalc-style formulas, ~1 min accuracy). The only network call is the
// optional place search (Open-Meteo geocoding, keyless) through ctx.data.http.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('ghw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })

  // ───────────────────────── colour ─────────────────────────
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
  let C = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#1d140c', 0.4) : mix(bg0, '#f8efe3', 0.85)
    C = {
      bg, tx,
      sf: dark ? mix(bg, '#ffffff', 0.055) : '#ffffff',
      sf2: dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', '#c8692a', 0.07),
      mu: mix(tx, bg, 0.46),
      ac: dark ? '#ffa155' : '#c8581a',
      gold: dark ? '#ffc061' : '#e39a1d',
      blue: dark ? '#8fa3ff' : '#3f5bd0',
      track: dark ? mix(bg, tx, 0.11) : mix('#ffffff', '#5a2a08', 0.09)
    }
    const V = {
      '--bg': bg, '--sf': C.sf, '--sf2': C.sf2, '--tx': tx, '--mu': C.mu,
      '--hair': dark ? mix(bg, tx, 0.16) : mix('#ffffff', '#5a2a08', 0.13),
      '--ac': C.ac, '--gold': C.gold, '--blue': C.blue, '--track': C.track,
      '--ac-soft': dark ? mix(bg, C.ac, 0.2) : mix('#ffffff', C.ac, 0.11),
      '--blue-soft': dark ? mix(bg, C.blue, 0.2) : mix('#ffffff', C.blue, 0.1),
      '--gold-soft': dark ? mix(bg, C.gold, 0.2) : mix('#ffffff', C.gold, 0.14),
      '--ac-ink': dark ? '#2a1404' : '#ffffff',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(90,40,8,.05), 0 10px 28px rgba(90,40,8,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(40,18,4,.32)'
    }
    for (const k in V) app.style.setProperty(k, V[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // The hero is the sky: [altitude°, top, middle, horizon]
  const SKY = [
    [-90, '#04060e', '#080c1c', '#0f142c'], [-18, '#060a1a', '#0d142e', '#1a2246'],
    [-12, '#0b1332', '#172458', '#2b3a76'], [-6, '#13235a', '#2b4494', '#5c6db6'],
    [-4, '#1c3272', '#475ca9', '#b9809f'], [-1, '#2a4890', '#7478ba', '#ef935f'],
    [2, '#3760a8', '#c98670', '#ffaf66'], [6, '#477ac2', '#dca27a', '#ffcb87'],
    [12, '#3e84d4', '#78ade3', '#a9cdee'], [30, '#2f7dd8', '#5c9fe6', '#94c4ee'],
    [90, '#2873d2', '#4f97e4', '#86bcec']
  ]
  function skyAt(alt) {
    let i = 0
    while (i < SKY.length - 2 && alt > SKY[i + 1][0]) i++
    const a = SKY[i], b = SKY[i + 1], t = Math.max(0, Math.min(1, (alt - a[0]) / (b[0] - a[0])))
    const k = dark ? 0.16 : 0
    return [1, 2, 3].map((j) => mix(mix(a[j], b[j], t), '#000000', k))
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const DEVICE_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' } })()
  const validTz = (tz) => { try { new Intl.DateTimeFormat(LOC, { timeZone: tz }); return true } catch { return false } }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const ok = (v) => typeof v === 'number' && isFinite(v)
  const DAY = 864e5
  const fmts = new Map()
  function F(tz, kind) {
    const k = tz + '|' + kind
    let f = fmts.get(k)
    if (!f) {
      const o = {
        t: { hour: 'numeric', minute: '2-digit' },
        hm: { hour: 'numeric', minute: '2-digit', hour12: true },
        h: { hour: 'numeric' },
        p: { hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' },
        off: { timeZoneName: 'shortOffset' }
      }[kind]
      try { f = new Intl.DateTimeFormat(LOC, { ...o, timeZone: tz }) } catch { f = new Intl.DateTimeFormat(LOC, o) }
      fmts.set(k, f)
    }
    return f
  }
  const fmtDayLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
  const fmtDayMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
  const fmtWk = new Intl.DateTimeFormat(LOC, { weekday: 'short', timeZone: 'UTC' })
  const fmtMd = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const nf1f = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1, minimumFractionDigits: 1 })
  const nf1 = { format: (v) => nf1f.format(v).replace('-', '−') }
  // keep "PM" glued to its time; thin spaces from formatRange become plain ones
  const nb = (x) => x.replace(/[\u2009\u202f]/g, ' ').replace(/ ([AP]M)/g, '\u00a0$1')
  const tm = (ms, tz) => (ok(ms) ? nb(F(tz, 't').format(ms)) : '—')
  const tmShort = (ms, tz) => tm(ms, tz).replace(/[\s\u00a0]?[AP]M$/, '')
  function range(a, b, tz) {
    if (!ok(a) || !ok(b)) return '—'
    const f = F(tz, 't')
    try { if (f.formatRange) return nb(f.formatRange(a, b)) } catch {}
    return nb(`${f.format(a)} – ${f.format(b)}`)
  }
  function parts(ms, tz) {
    const o = {}
    for (const p of F(tz, 'p').formatToParts(ms)) if (p.type !== 'literal') o[p.type] = Number(p.value)
    return { y: o.year, m: o.month, d: o.day, h: o.hour % 24, mi: o.minute, s: o.second }
  }
  const tzOff = (ms, tz) => { const p = parts(ms, tz); return (Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000) / 6e4 }
  function zoned(y, m, d, h, mi, tz) {
    const g = Date.UTC(y, m - 1, d, h, mi)
    const o = tzOff(g, tz)
    let t = g - o * 6e4
    const o2 = tzOff(t, tz)
    if (o2 !== o) t = g - o2 * 6e4
    return t
  }
  function dur(ms, secs) {
    if (!ok(ms)) return '—'
    if (secs && Math.abs(ms) < 36e5) {
      const s = Math.max(0, Math.round(ms / 1000))
      return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
    }
    const m = Math.max(0, Math.round(ms / 6e4)), h = Math.floor(m / 60), r = m % 60
    if (!h && !r) return '<1m'
    return h ? (r ? `${h}h ${r}m` : `${h}h`) : `${r}m`
  }
  const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
  const compass = (az) => POINTS[Math.round(((az % 360) + 360) % 360 / 22.5) % 16]
  const coord = (lat, lon) => `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? 'E' : 'W'}`
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    chevL: '<path d="M14.5 6l-6 6 6 6"/>', chevR: '<path d="M9.5 6l6 6-6 6"/>', chev: '<path d="M8 10l4 4 4-4"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>', search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    rise: '<path d="M3 18h18M7 14a5 5 0 0 1 10 0M12 3v4M9.5 5.5L12 3l2.5 2.5M4.5 10.5l1.4 1M19.5 10.5l-1.4 1"/>',
    set: '<path d="M3 18h18M7 14a5 5 0 0 1 10 0M12 3v4M9.5 4.5L12 7l2.5-2.5M4.5 10.5l1.4 1M19.5 10.5l-1.4 1"/>',
    noon: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
    cam: '<path d="M4 8h3l1.6-2.2h6.8L17 8h3v11H4z"/><circle cx="12" cy="13.2" r="3.4"/>'
  }

  // ───────────────────────── sun maths (SunCalc-style) ─────────────────────────
  const RAD = Math.PI / 180, J1970 = 2440588, J2000 = 2451545, OBL = RAD * 23.4397
  const toDays = (ms) => ms / DAY - 0.5 + J1970 - J2000
  const fromJ = (j) => (j + 0.5 - J1970) * DAY
  const meanAn = (d) => RAD * (357.5291 + 0.98560028 * d)
  const eclLon = (M) => M + RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + RAD * 102.9372 + Math.PI
  const decl = (l) => Math.asin(Math.sin(OBL) * Math.sin(l))
  const rasc = (l) => Math.atan2(Math.sin(l) * Math.cos(OBL), Math.cos(l))
  function sunPos(ms, lat, lon) {
    const lw = RAD * -lon, phi = RAD * lat, d = toDays(ms), L = eclLon(meanAn(d)), dec = decl(L)
    const H = RAD * (280.16 + 360.9856235 * d) - lw - rasc(L)
    const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H))
    const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi))
    return { alt: alt / RAD, az: ((az / RAD + 180) % 360 + 360) % 360 }
  }
  const ANG = { astro: -18, naut: -12, civil: -6, blue: -4, sun: -0.833, gold: 6 }
  function sunTimes(ms, lat, lon) {
    const lw = RAD * -lon, phi = RAD * lat, d = toDays(ms)
    const n = Math.round(d - 0.0009 - lw / (2 * Math.PI))
    const ds = 0.0009 + lw / (2 * Math.PI) + n
    const M = meanAn(ds), L = eclLon(M), dec = decl(L)
    const Jnoon = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L)
    const out = { noon: fromJ(Jnoon), r: {}, s: {} }
    for (const k in ANG) {
      const c = (Math.sin(ANG[k] * RAD) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec))
      if (!(c >= -1 && c <= 1)) { out.r[k] = out.s[k] = NaN; continue }
      const a = 0.0009 + (Math.acos(c) + lw) / (2 * Math.PI) + n
      const Jset = J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L)
      out.s[k] = fromJ(Jset); out.r[k] = fromJ(Jnoon - (Jset - Jnoon))
    }
    return out
  }
  const PH = {
    day: { n: 'Daylight', c: () => '#ffffff' }, gold: { n: 'Golden hour', c: () => C.gold }, blue: { n: 'Blue hour', c: () => C.blue },
    naut: { n: 'Nautical twilight', c: () => '#5d6aa8' }, astro: { n: 'Astronomical twilight', c: () => '#3b437a' }, night: { n: 'Night', c: () => '#262a4a' }
  }
  const phaseOf = (alt) => (alt >= 6 ? 'day' : alt >= -4 ? 'gold' : alt >= -6 ? 'blue' : alt >= -12 ? 'naut' : alt >= -18 ? 'astro' : 'night')

  // the place-local calendar date `off` days from today (UTC-noon ms used only as a label key)
  function dateOf(p, off) {
    const t = parts(Date.now(), p.tz)
    const u = new Date(Date.UTC(t.y, t.m - 1, t.d + off, 12))
    return { y: u.getUTCFullYear(), m: u.getUTCMonth() + 1, d: u.getUTCDate(), label: u.getTime() }
  }
  const cache = new Map()
  function dayData(p, y, m, d) {
    const key = `${p.lat},${p.lon},${p.tz},${y}-${m}-${d}`
    if (cache.has(key)) return cache.get(key)
    const start = zoned(y, m, d, 0, 0, p.tz), end = zoned(y, m, d + 1, 0, 0, p.tz), noonL = zoned(y, m, d, 12, 0, p.tz)
    const T = sunTimes(noonL, p.lat, p.lon)
    const noonAlt = sunPos(T.noon, p.lat, p.lon).alt
    const curve = []
    const N = 144
    let minAlt = 90
    for (let i = 0; i <= N; i++) { const t = start + (end - start) * i / N, s = sunPos(t, p.lat, p.lon); curve.push({ t, alt: s.alt, az: s.az }); if (s.alt < minAlt) minAlt = s.alt }
    const r = T.r, s = T.s
    const gold = [], blue = []
    if (ok(r.blue) && ok(r.gold)) gold.push([r.blue, r.gold])
    if (ok(s.gold) && ok(s.blue)) gold.push([s.gold, s.blue])
    if (ok(r.blue) && !ok(r.gold) && noonAlt < 6) gold.push([r.blue, s.blue])
    if (!ok(r.blue) && ok(s.gold) && minAlt > -4) gold.push([s.gold, r.gold + DAY])
    if (ok(r.civil) && ok(r.blue)) blue.push([r.civil, r.blue])
    if (ok(s.blue) && ok(s.civil)) blue.push([s.blue, s.civil])
    if (!ok(r.civil) && ok(s.blue) && minAlt > -6) blue.push([s.blue, r.blue + DAY])
    const rise = r.sun, set = s.sun
    const len = ok(rise) && ok(set) ? set - rise : noonAlt > 0 ? DAY : 0
    const out = { start, end, T, noonAlt, minAlt, curve, gold, blue, rise, set, len,
      riseAz: ok(rise) ? sunPos(rise, p.lat, p.lon).az : NaN, setAz: ok(set) ? sunPos(set, p.lat, p.lon).az : NaN }
    if (cache.size > 80) cache.delete(cache.keys().next().value)
    cache.set(key, out)
    return out
  }
  const dayFor = (p, off) => { const q = dateOf(p, off); return { ...dayData(p, q.y, q.m, q.d), label: q.label } }
  function events(D) {
    const r = D.T.r, s = D.T.s, E = []
    const add = (t, n, k, note) => { if (ok(t) && t >= D.start - 6e4 && t < D.end + 6e4) E.push({ t, n, k, note }) }
    add(r.astro, 'Astronomical dawn', 'astro', 'Sun at −18°, the first light')
    add(r.naut, 'Nautical dawn', 'naut', 'Horizon becomes visible, −12°')
    add(r.civil, 'Blue hour begins', 'blue', 'Deep, even blue light, −6°')
    add(r.blue, 'Golden hour begins', 'gold', 'Warm low light from −4°')
    add(r.sun, 'Sunrise', 'rise', ok(D.riseAz) ? `Due ${compass(D.riseAz)} · ${Math.round(D.riseAz)}°` : '')
    if (ok(r.gold)) add(r.gold, 'Golden hour ends', 'day', 'Sun climbs past +6°')
    add(D.T.noon, 'Solar noon', 'noon', `Highest point, ${nf1.format(D.noonAlt)}° up`)
    if (ok(s.gold)) add(s.gold, 'Golden hour begins', 'gold', 'Sun drops below +6°')
    add(s.sun, 'Sunset', 'set', ok(D.setAz) ? `Due ${compass(D.setAz)} · ${Math.round(D.setAz)}°` : '')
    add(s.blue, 'Blue hour begins', 'blue', 'Golden light fades at −4°')
    add(s.civil, 'Blue hour ends', 'naut', 'Civil dusk, −6°')
    add(s.naut, 'Nautical dusk', 'astro', 'Horizon fades, −12°')
    add(s.astro, 'Night', 'night', 'Fully dark, −18°')
    return E.sort((a, b) => a.t - b.t)
  }

  // ───────────────────────── places ─────────────────────────
  const CITIES = [
    ['New York', 'United States', 40.7128, -74.006, 'America/New_York'], ['Los Angeles', 'United States', 34.0522, -118.2437, 'America/Los_Angeles'],
    ['San Francisco', 'United States', 37.7749, -122.4194, 'America/Los_Angeles'], ['Chicago', 'United States', 41.8781, -87.6298, 'America/Chicago'],
    ['Miami', 'United States', 25.7617, -80.1918, 'America/New_York'], ['Seattle', 'United States', 47.6062, -122.3321, 'America/Los_Angeles'],
    ['Denver', 'United States', 39.7392, -104.9903, 'America/Denver'], ['Honolulu', 'United States', 21.3069, -157.8583, 'Pacific/Honolulu'],
    ['Anchorage', 'United States', 61.2181, -149.9003, 'America/Anchorage'], ['Toronto', 'Canada', 43.6532, -79.3832, 'America/Toronto'],
    ['Vancouver', 'Canada', 49.2827, -123.1207, 'America/Vancouver'], ['Mexico City', 'Mexico', 19.4326, -99.1332, 'America/Mexico_City'],
    ['Rio de Janeiro', 'Brazil', -22.9068, -43.1729, 'America/Sao_Paulo'], ['Buenos Aires', 'Argentina', -34.6037, -58.3816, 'America/Argentina/Buenos_Aires'],
    ['London', 'United Kingdom', 51.5074, -0.1278, 'Europe/London'], ['Paris', 'France', 48.8566, 2.3522, 'Europe/Paris'],
    ['Lisbon', 'Portugal', 38.7223, -9.1393, 'Europe/Lisbon'], ['Barcelona', 'Spain', 41.3874, 2.1686, 'Europe/Madrid'],
    ['Rome', 'Italy', 41.9028, 12.4964, 'Europe/Rome'], ['Berlin', 'Germany', 52.52, 13.405, 'Europe/Berlin'],
    ['Amsterdam', 'Netherlands', 52.3676, 4.9041, 'Europe/Amsterdam'], ['Reykjavík', 'Iceland', 64.1466, -21.9426, 'Atlantic/Reykjavik'],
    ['Oslo', 'Norway', 59.9139, 10.7522, 'Europe/Oslo'], ['Tromsø', 'Norway', 69.6492, 18.9553, 'Europe/Oslo'],
    ['Istanbul', 'Türkiye', 41.0082, 28.9784, 'Europe/Istanbul'], ['Santorini', 'Greece', 36.3932, 25.4615, 'Europe/Athens'],
    ['Cairo', 'Egypt', 30.0444, 31.2357, 'Africa/Cairo'], ['Cape Town', 'South Africa', -33.9249, 18.4241, 'Africa/Johannesburg'],
    ['Nairobi', 'Kenya', -1.2921, 36.8219, 'Africa/Nairobi'], ['Dubai', 'United Arab Emirates', 25.2048, 55.2708, 'Asia/Dubai'],
    ['Mumbai', 'India', 19.076, 72.8777, 'Asia/Kolkata'], ['Bangkok', 'Thailand', 13.7563, 100.5018, 'Asia/Bangkok'],
    ['Singapore', 'Singapore', 1.3521, 103.8198, 'Asia/Singapore'], ['Bali', 'Indonesia', -8.6705, 115.2126, 'Asia/Makassar'],
    ['Hong Kong', 'China', 22.3193, 114.1694, 'Asia/Hong_Kong'], ['Tokyo', 'Japan', 35.6762, 139.6503, 'Asia/Tokyo'],
    ['Kyoto', 'Japan', 35.0116, 135.7681, 'Asia/Tokyo'], ['Seoul', 'South Korea', 37.5665, 126.978, 'Asia/Seoul'],
    ['Sydney', 'Australia', -33.8688, 151.2093, 'Australia/Sydney'], ['Auckland', 'New Zealand', -36.8485, 174.7633, 'Pacific/Auckland']
  ].map(([name, sub, lat, lon, tz]) => ({ name, sub, lat, lon, tz }))
  const POPULAR = ['New York', 'London', 'Paris', 'Tokyo', 'Los Angeles', 'Sydney', 'Reykjavík', 'Santorini']
  const EXAMPLES = ['San Francisco', 'Reykjavík', 'Cape Town']
  const places = new Map()
  let sel = typeof ctx.state?.sel === 'string' ? ctx.state.sel : null
  let dayOff = 0
  let loaded = false
  const sorted = () => [...places.values()].sort((a, b) => (a.order || 0) - (b.order || 0))
  const current = () => places.get(sel) || sorted()[0] || null
  function sanitize(v) {
    if (!v || typeof v !== 'object' || !v.id) return null
    const lat = Number(v.lat), lon = Number(v.lon)
    if (!ok(lat) || !ok(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
    return { id: String(v.id).slice(0, 40), name: String(v.name || 'Place').slice(0, 60), sub: String(v.sub || '').slice(0, 80), lat, lon,
      tz: typeof v.tz === 'string' && validTz(v.tz) ? v.tz : DEVICE_TZ, order: Number(v.order) || 0, sample: !!v.sample }
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'gh-app'
  app.innerHTML = `
<style>
#root.ghw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.ghw>#gh-app{overflow:hidden!important;min-height:0}
#gh-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#gh-app *{box-sizing:border-box}
#root #gh-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent}
#root #gh-app svg{max-height:none!important}
#root #gh-app canvas{max-width:none!important;max-height:none!important}
#root #gh-app :is(h1,h2,p,label,li){overflow-wrap:normal}
#gh-app .ic{width:20px;height:20px;flex:none}
#gh-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#root #gh-app :is(.place,.dn,.chip,.tile,.wk,.cta,.ghost,.clr,.res,.city,.iconbtn,.pl,.tryex,.today):active{transform:scale(.96)}
/* header */
#gh-app .hd{display:flex;align-items:flex-end;gap:10px;padding:2px 2px 0}
#gh-app .hd .t{flex:1;min-width:0}
#gh-app .eyebrow{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #gh-app .place{display:flex;align-items:center;gap:4px;max-width:100%;margin-top:2px;text-align:left}
#gh-app .place h1{margin:0;font-size:32px;line-height:1.08;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#gh-app .place .ic{width:22px;height:22px;color:var(--mu);margin-top:4px}
#gh-app .psub{font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
#root #gh-app .iconbtn{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;color:var(--tx);background:var(--sf);border:var(--border);box-shadow:var(--shadow);flex:none;margin-bottom:4px}
#root #gh-app .chips{max-width:none!important;display:flex;gap:8px;overflow-x:auto;margin:12px -16px 0;padding:0 16px 2px;scrollbar-width:none;touch-action:pan-x pan-y}
#gh-app .chips::-webkit-scrollbar{display:none}
#root #gh-app .chip{flex:none;height:36px;padding:0 14px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14px;font-weight:700;color:var(--mu);display:flex;align-items:center;gap:6px}
#root #gh-app .chip.on{background:var(--tx);color:var(--bg);box-shadow:none}
#gh-app .chip em{font-style:normal;font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 6px;border-radius:7px;background:var(--ac-soft);color:var(--ac)}
#gh-app .chip.on em{background:rgba(255,255,255,.18);color:inherit}
#gh-app .dnav{display:flex;align-items:center;gap:8px;margin-top:12px}
#root #gh-app .dn{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx);flex:none}
#root #gh-app .dn[disabled]{opacity:.35}
#gh-app .dlab{flex:1;min-width:0;text-align:center}
#gh-app .dlab b{display:block;font-size:16px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gh-app .dlab span{display:block;font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap}
#root #gh-app .today{height:30px;padding:0 10px;border-radius:15px;background:var(--ac-soft);color:var(--ac);font-weight:800;font-size:12.5px;margin-top:2px}
/* hero = the sky */
#gh-app .hero{position:relative;margin-top:12px;border-radius:28px;overflow:hidden;color:#fff;background:linear-gradient(180deg,var(--sky0) 0%,var(--sky1) 55%,var(--sky2) 100%);transition:background .8s;box-shadow:0 14px 34px -14px color-mix(in srgb,var(--sky2) 70%,transparent)}
#gh-app .hero::after{content:"";position:absolute;inset:0;pointer-events:none;background:radial-gradient(120% 60% at 50% 105%,color-mix(in srgb,var(--sky2) 80%,#fff 20%),transparent 60%);opacity:.5}
#gh-app .hero.golden::after{animation:gh-glow 4s ease-in-out infinite}
#gh-app .hero .stars{position:absolute;inset:0;pointer-events:none;opacity:var(--starA,0);transition:opacity .8s;background-image:radial-gradient(1.2px 1.2px at 12% 18%,#fff 60%,transparent),radial-gradient(1px 1px at 28% 8%,#fff 60%,transparent),radial-gradient(1.4px 1.4px at 84% 14%,#fff 60%,transparent),radial-gradient(1px 1px at 70% 30%,#fff 60%,transparent),radial-gradient(1px 1px at 92% 40%,#fff 60%,transparent),radial-gradient(1.2px 1.2px at 6% 42%,#fff 60%,transparent),radial-gradient(1px 1px at 46% 5%,#fff 60%,transparent),radial-gradient(1px 1px at 58% 22%,#fff 60%,transparent)}
#gh-app .hero>*{position:relative;z-index:1}
#gh-app .htop{padding:16px 18px 0;text-shadow:0 1px 14px rgba(0,8,30,.28)}
#gh-app .hrow{display:flex;align-items:center;justify-content:space-between;gap:10px}
#gh-app .ph{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px 0 8px;border-radius:13px;background:rgba(255,255,255,.18);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);font-size:12.5px;font-weight:800;letter-spacing:.02em;white-space:nowrap;text-shadow:none}
#gh-app .ph i{width:10px;height:10px;border-radius:50%;background:var(--phc,#fff);box-shadow:0 0 0 2px rgba(255,255,255,.35)}
#gh-app .hclock{font-size:13px;font-weight:700;opacity:.88;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#gh-app .lb{margin-top:14px;font-size:12.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;opacity:.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gh-app .hero.scrub .lb{text-transform:none;letter-spacing:.01em;font-size:14px}
#gh-app .big{font-size:50px;line-height:1.02;font-weight:800;letter-spacing:-.035em;margin-top:2px;white-space:nowrap}
#gh-app .big small{font-size:24px;font-weight:750;letter-spacing:-.01em;margin-left:4px;opacity:.85}
#gh-app .sub{margin-top:4px;font-size:15px;font-weight:650;opacity:.92;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gh-app .prog{height:5px;border-radius:3px;background:rgba(255,255,255,.22);margin-top:10px;overflow:hidden;display:none}
#gh-app .prog.on{display:block}
#gh-app .prog i{display:block;height:100%;border-radius:3px;background:#fff;transition:width .6s}
#gh-app .dialw{position:relative;margin-top:6px;touch-action:pan-y}
#gh-app .dialw canvas{display:block;width:100%}
#gh-app .tip{position:absolute;top:2px;transform:translateX(-50%);padding:5px 10px;border-radius:12px;background:rgba(10,14,40,.55);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);font-size:12.5px;font-weight:750;white-space:nowrap;opacity:0;transition:opacity .15s;pointer-events:none}
#gh-app .tip.on{opacity:1}
#gh-app .tip span{opacity:.75;font-weight:650}
#gh-app .rs{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:rgba(255,255,255,.14);border-top:1px solid rgba(255,255,255,.14)}
#gh-app .rs div{padding:10px 8px 12px;text-align:center;background:rgba(6,10,30,.16);min-width:0}
#gh-app .rs small{display:flex;align-items:center;justify-content:center;gap:4px;font-size:11px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;opacity:.8;white-space:nowrap}
#gh-app .rs small .ic{width:14px;height:14px}
#gh-app .rs b{display:block;margin-top:2px;font-size:16.5px;font-weight:800;white-space:nowrap}
#gh-app .hint{position:absolute;right:16px;top:8px;font-size:11.5px;font-weight:700;opacity:.65;pointer-events:none;transition:opacity .4s}
/* banner */
#gh-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600}
#gh-app .banner p{margin:0;flex:1;min-width:0}
#gh-app .banner p b{color:var(--ac)}
#root #gh-app .clr{height:36px;padding:0 12px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:800;font-size:13.5px;flex:none}
/* magic hour tiles */
#gh-app .mh{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}
#gh-app .mt{min-width:0;padding:13px 12px 12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:gh-in .45s both}
#gh-app .mt>small{display:flex;align-items:center;gap:5px;font-size:11.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#gh-app .mt>small .ic{width:15px;height:15px;color:var(--ac)}
#gh-app .band{margin-top:9px;padding:8px 10px;border-radius:14px;min-width:0}
#gh-app .band.gold{background:var(--gold-soft)}
#gh-app .band.blue{background:var(--blue-soft)}
#gh-app .band.now{box-shadow:inset 0 0 0 2px var(--bc)}
#gh-app .band span{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:800;color:var(--bc);white-space:nowrap}
#gh-app .band span i{width:8px;height:8px;border-radius:50%;background:var(--bc)}
#gh-app .band span u{text-decoration:none;margin-left:auto;font-weight:700;opacity:.8}
#gh-app .band b{display:block;margin-top:2px;font-size:clamp(13px,3.85vw,15px);line-height:1.25;font-weight:800;letter-spacing:-.015em}
#gh-app .band.none b{font-size:13px;color:var(--mu);font-weight:650;white-space:normal}
/* sections */
#gh-app .sec{margin-top:22px}
#gh-app .sh{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:0 4px 8px}
#gh-app .sh h2{margin:0;font-size:19px;font-weight:800;letter-spacing:-.01em}
#gh-app .sh span{font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap}
#gh-app .card{background:var(--sf);border-radius:24px;border:var(--border);box-shadow:var(--shadow);padding:14px}
/* timeline */
#gh-app .tl{position:relative;padding:2px 0}
#gh-app .ev{position:relative;display:flex;align-items:center;gap:12px;min-height:50px;padding:5px 2px;animation:gh-in .4s both}
#gh-app .ev::before{content:"";position:absolute;left:15px;top:36px;bottom:-14px;width:2px;background:var(--track)}
#gh-app .ev:last-child::before{display:none}
#gh-app .ev .dot{width:32px;height:32px;border-radius:50%;flex:none;display:grid;place-items:center;background:var(--sf2);color:var(--ec);border:2px solid color-mix(in srgb,var(--ec) 55%,transparent)}
#gh-app .ev .dot i{width:10px;height:10px;border-radius:50%;background:var(--ec)}
#gh-app .ev .dot .ic{width:16px;height:16px}
#gh-app .ev .ex{flex:1;min-width:0}
#gh-app .ev b{display:flex;align-items:center;gap:7px;font-size:15px;font-weight:750;white-space:nowrap}
#gh-app .ev b em{font-style:normal;font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;padding:2px 7px;border-radius:8px;background:var(--ac);color:var(--ac-ink)}
#gh-app .ev .ex span{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gh-app .ev .et{font-size:15px;font-weight:800;white-space:nowrap;text-align:right}
#gh-app .ev .et small{display:block;font-size:11.5px;color:var(--mu);font-weight:650}
#gh-app .ev.past>*{opacity:.42}
#gh-app .ev.next .dot{box-shadow:0 0 0 5px color-mix(in srgb,var(--ec) 22%,transparent)}
/* compass */
#gh-app .cmp{display:flex;align-items:center;gap:14px}
#gh-app .cmp svg{width:156px;height:156px;flex:none;display:block}
#gh-app .cst{flex:1;min-width:0;display:flex;flex-direction:column;gap:10px}
#gh-app .cst div{min-width:0}
#gh-app .cst small{display:flex;align-items:center;gap:5px;font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#gh-app .cst small .ic{width:14px;height:14px;color:var(--ac)}
#gh-app .cst b{display:block;font-size:17px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gh-app .cst b u{text-decoration:none;font-size:13px;font-weight:700;color:var(--mu);margin-left:4px}
/* daylight */
#gh-app .dl{display:flex;align-items:flex-end;justify-content:space-between;gap:4px 10px;flex-wrap:wrap}
#gh-app .dl .v{font-size:30px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#gh-app .dl .d{font-size:13px;font-weight:700;padding:4px 9px;border-radius:10px;background:var(--sf2);color:var(--mu);white-space:nowrap;margin-bottom:5px}
#gh-app .dl .d.up{background:var(--gold-soft);color:var(--ac)}
#gh-app .dl .d.dn2{background:var(--blue-soft);color:var(--blue)}
#gh-app .yr{margin-top:10px}
#gh-app .yr svg{display:block;width:100%;height:auto;overflow:visible}
#gh-app .yrl{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
#gh-app .yrl div{padding:8px 10px;border-radius:14px;background:var(--sf2);min-width:0}
#gh-app .yrl small{display:block;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu)}
#gh-app .yrl b{display:block;font-size:14.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* week */
#gh-app .wks{display:flex;flex-direction:column}
#root #gh-app .wk{display:grid;grid-template-columns:54px 1fr 84px;align-items:center;gap:10px;width:100%;min-height:52px;padding:6px 6px;border-radius:14px;text-align:left;animation:gh-in .4s both}
#gh-app .wk+.wk{border-top:1px solid var(--track);border-radius:0 0 14px 14px}
#root #gh-app .wk.on{background:var(--ac-soft)}
#gh-app .wk .wd b{display:block;font-size:15px;font-weight:800}
#gh-app .wk .wd span{display:block;font-size:12px;color:var(--mu);font-weight:600}
#gh-app .wk .wb{position:relative;height:22px;border-radius:11px;background:var(--track);overflow:hidden;min-width:0}
#gh-app .wk .wb i{position:absolute;top:0;bottom:0}
#root #gh-app .wk.wax{min-height:0;padding:0 6px;animation:none;border:0}
#gh-app .wk.wax+.wk{border-top:0}
#gh-app .ax{position:relative;height:16px}
#gh-app .ax span{position:absolute;top:0;transform:translateX(-50%);font-size:10.5px;font-weight:750;color:var(--mu)}
#gh-app .ax span:first-child{transform:none}
#gh-app .ax span:last-child{transform:translateX(-100%)}
#gh-app .wlg{display:flex;gap:14px;justify-content:center;padding:8px 0 4px;font-size:12px;color:var(--mu);font-weight:650}
#gh-app .wlg i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
#gh-app .wk .wt{text-align:right;font-size:14px;font-weight:800;white-space:nowrap}
#gh-app .wk .wt small{display:block;font-size:11.5px;color:var(--mu);font-weight:650}
#gh-app .note{margin:16px 6px 0;font-size:12px;color:var(--mu);text-align:center;font-weight:550}
/* empty / skeleton / error */
#gh-app .empty{margin-top:14px;padding:26px 18px 20px;border-radius:28px;text-align:center;color:#fff;background:linear-gradient(180deg,#2f4f99,#b97f98 60%,#ffb36b);position:relative;overflow:hidden}
#gh-app .empty .sunb{width:84px;height:84px;margin:4px auto 8px;border-radius:50%;background:radial-gradient(circle,#fff6d6 0 34%,#ffd27a 35% 52%,rgba(255,200,110,.0) 72%)}
#gh-app .empty b{display:block;font-size:22px;font-weight:800;letter-spacing:-.01em}
#gh-app .empty p{margin:6px 8px 16px;font-size:14.5px;opacity:.92}
#gh-app .empty .cities{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:12px}
#root #gh-app .city{height:36px;padding:0 13px;border-radius:18px;background:rgba(255,255,255,.2);color:#fff;font-weight:750;font-size:14px}
#root #gh-app .cta{height:52px;padding:0 22px;border-radius:26px;background:#fff;color:#7a3a10;font-weight:800;font-size:16.5px;display:inline-flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 8px 22px rgba(60,20,0,.18)}
#root #gh-app .tryex{height:44px;padding:0 16px;border-radius:22px;margin-top:10px;color:#fff;font-weight:800;font-size:15px;text-decoration:underline;text-underline-offset:3px}
#gh-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:gh-sh 1.2s linear infinite;border-radius:18px}
#gh-app .err{margin-top:30px;padding:24px;text-align:center;background:var(--sf);border-radius:24px;border:var(--border);box-shadow:var(--shadow)}
#gh-app .err b{display:block;font-size:18px}
#gh-app .err p{color:var(--mu);margin:6px 0 16px}
#root #gh-app .ghost{height:48px;padding:0 22px;border-radius:24px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16px}
/* sheet */
#gh-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #gh-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#gh-app .layer.show{display:block}
#gh-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#gh-app .layer.open .scrim{opacity:1}
#root #gh-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;height:88%;max-height:88%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(10px,env(safe-area-inset-bottom))}
#root #gh-app .layer.open .panel{transform:translateY(0)}
#root #gh-app .panel.drag{transition:none}
#gh-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#gh-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#gh-app .shd{display:flex;align-items:center;justify-content:space-between;padding:0 18px 10px;flex:none}
#gh-app .shd b{font-size:20px;font-weight:800}
#root #gh-app .shd .iconbtn{width:40px;height:40px;box-shadow:none;background:var(--sf2);margin:0}
#gh-app .srch{position:relative;margin:0 18px 6px;flex:none}
#gh-app .srch .ic{position:absolute;left:14px;top:15px;color:var(--mu);width:20px;height:20px}
#root #gh-app .srch input{width:100%;height:50px;min-height:0;border:1.5px solid var(--hair);border-radius:16px;padding:0 14px 0 42px;background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:600;outline:0;user-select:text;-webkit-user-select:text;-webkit-appearance:none;appearance:none}
#gh-app .srch input::-webkit-search-cancel-button{-webkit-appearance:none;display:none}
#root #gh-app .srch input:focus{border-color:var(--ac);box-shadow:0 0 0 4px var(--ac-soft)}
#gh-app .sbody{flex:1;overflow-y:auto;padding:0 18px 8px;overscroll-behavior:contain;min-height:0}
#gh-app .lbl{display:block;margin:16px 2px 6px;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu)}
#gh-app .pls{display:flex;flex-direction:column;gap:2px}
#gh-app .plr{display:flex;align-items:center;gap:6px}
#root #gh-app :is(.pl,.res){flex:1;min-width:0;display:flex;align-items:center;gap:12px;min-height:56px;padding:6px 8px;border-radius:14px;text-align:left}
#root #gh-app .pl.on{background:var(--ac-soft)}
#gh-app :is(.pl,.res) .pi{width:36px;height:36px;border-radius:12px;flex:none;display:grid;place-items:center;background:var(--sf2);color:var(--ac)}
#gh-app :is(.pl,.res) .pi .ic{width:18px;height:18px}
#gh-app :is(.pl,.res) .px{min-width:0;flex:1}
#gh-app :is(.pl,.res) b{display:flex;align-items:center;gap:6px;font-size:16px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gh-app :is(.pl,.res) b em{font-style:normal;font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 6px;border-radius:7px;background:var(--ac-soft);color:var(--ac)}
#gh-app :is(.pl,.res) span{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gh-app :is(.pl,.res) .rt{font-size:12.5px;font-weight:750;color:var(--mu);white-space:nowrap;text-align:right}
#gh-app :is(.pl,.res) .rt small{display:block;color:var(--gold);font-weight:800}
#root #gh-app .del{width:44px;height:44px;border-radius:14px;display:grid;place-items:center;color:var(--mu);flex:none}
#gh-app .smsg{padding:14px 8px;font-size:14px;color:var(--mu);font-weight:600;text-align:center}
#gh-app .smsg.bad{color:var(--tx)}
#root #gh-app .smsg button{display:inline-flex;height:36px;padding:0 14px;margin-top:8px;border-radius:18px;background:var(--ac-soft);color:var(--ac);font-weight:800;align-items:center}
#gh-app .ccl{display:flex;flex-wrap:wrap;gap:8px}
#root #gh-app .ccl .chip{box-shadow:none;background:var(--sf2);color:var(--tx)}
#gh-app .rsk{height:48px;margin:6px 0}
/* toast */
#root #gh-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:#2a1708;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #gh-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#gh-app .toast span{overflow:hidden;text-overflow:ellipsis}
#root #gh-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ffc98f;font-weight:750}
#root #gh-app .toast.noact button{display:none}
#root #gh-app .toast.noact{padding:11px 18px}
/* compact card */
#gh-app.compact .scroll{padding:8px}
#gh-app.compact :is(.hd,.chips,.dnav,.banner,.mh,.sec,.note){display:none!important}
#gh-app.compact .hero{margin-top:0;border-radius:22px;box-shadow:none}
#gh-app.compact .htop{padding:12px 14px 0}
#gh-app.compact .lb{margin-top:8px}
#gh-app.compact .big{font-size:38px}
#gh-app.compact .sub{font-size:13.5px}
#gh-app.compact .rs div{padding:7px 6px 9px}
#gh-app.compact .rs b{font-size:14.5px}
#gh-app.compact .hint{display:none}
@keyframes gh-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes gh-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes gh-glow{0%,100%{opacity:.4}50%{opacity:.85}}
@media (prefers-reduced-motion:reduce){#gh-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer"><div class="scrim"></div><div class="panel" role="dialog" aria-label="Places"><div class="grab"><i></i></div>
<div class="shd"><b>Places</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="srch">${ic(I.search)}<input type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Search any town or city" aria-label="Search places"></div>
<div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button>Undo</button></div>`
  root.appendChild(app)
  const scroll = app.querySelector('.scroll')
  const layer = app.querySelector('.layer'), panel = app.querySelector('.panel'), sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab'), sinput = app.querySelector('.srch input')
  const toastEl = app.querySelector('.toast')
  applyVars()

  // compact card mode
  let compact = false
  function measure() {
    const h = root.clientHeight || app.clientHeight || 800
    const c = h > 0 && h < 470
    if (c !== compact) { compact = c; app.classList.toggle('compact', c); if (loaded) renderAll(false) }
  }
  measure()
  try {
    const ro = new ResizeObserver(() => { measure(); if (loaded) sizeDial() })
    ro.observe(root)
    cleanups.push(() => ro.disconnect())
  } catch {}

  // skeleton before the first await
  scroll.innerHTML = `<div class="sk" style="height:18px;width:40%;margin-top:6px"></div><div class="sk" style="height:34px;width:62%;margin-top:8px"></div>
<div class="sk" style="height:${compact ? 240 : 380}px;margin-top:16px;border-radius:28px"></div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px"><div class="sk" style="height:140px;border-radius:22px"></div><div class="sk" style="height:140px;border-radius:22px"></div></div>`

  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    toastEl.classList.toggle('noact', !undo)
    toastEl._undo = undo || null
    toastEl.classList.add('on')
    clearTimeout(toastEl._t)
    toastEl._t = setTimeout(() => { toastEl.classList.remove('on'); toastEl._undo = null }, undo ? 5000 : 3000)
  }
  cleanups.push(() => clearTimeout(toastEl._t))
  toastEl.querySelector('button').addEventListener('click', () => { const u = toastEl._undo; toastEl._undo = null; toastEl.classList.remove('on'); if (u) u() })
  const put = (p) => Promise.resolve().then(() => ctx.store.put('place:' + p.id, p)).catch(() => toast('Couldn’t save — check your connection'))
  const del = (id) => Promise.resolve().then(() => ctx.store.delete('place:' + id)).catch(() => toast('Couldn’t delete — check your connection'))
  const select = (id) => { sel = id; dayOff = 0; try { ctx.setState({ sel: id }) } catch {}; intro = 0 }

  function addPlace(c, opts = {}) {
    const dup = sorted().find((p) => Math.abs(p.lat - c.lat) < 0.02 && Math.abs(p.lon - c.lon) < 0.02)
    if (dup && !opts.sample) { select(dup.id); return dup }
    const p = sanitize({ id: uid(), name: c.name, sub: c.sub, lat: c.lat, lon: c.lon, tz: c.tz, order: Date.now() + (opts.i || 0), sample: !!opts.sample })
    if (!p) return null
    places.set(p.id, p); put(p)
    return p
  }
  function seedExamples() {
    let first = null
    EXAMPLES.forEach((n, i) => { const c = CITIES.find((x) => x.name === n); const p = c && addPlace(c, { sample: true, i }); if (p && !first) first = p })
    if (first) select(first.id)
  }

  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) {
      scroll.innerHTML = `<div class="err"><b>Couldn’t load your places</b><p>${esc(e?.message || 'Something went wrong.')}</p><button class="ghost" data-act="retry">Retry</button></div>`
      return
    }
    places.clear()
    let seeded = false
    for (const r of rows || []) {
      if (r.key === 'meta') { seeded = !!r.value?.seeded; continue }
      if (!String(r.key).startsWith('place:')) continue
      const p = sanitize(r.value)
      if (p) places.set(p.id, p)
    }
    if (!seeded) {
      Promise.resolve().then(() => ctx.store.put('meta', { seeded: true })).catch(() => {})
      if (!places.size) seedExamples()
    }
    if (!places.get(sel)) { const f = sorted()[0]; sel = f ? f.id : null }
    loaded = true
    renderAll(true)
  }

  // ───────────────────────── rendering ─────────────────────────
  let canvas = null, tipEl = null, scrubT = null, intro = 0, lastMinute = -1, nowRef = null
  function heroState(p, now) {
    // intervals across yesterday … in two days, so a countdown can cross midnight
    const iv = []
    for (let o = -1; o <= 2; o++) {
      const D = dayFor(p, o)
      for (const g of D.gold) iv.push({ k: 'gold', a: g[0], b: g[1], am: g[0] < D.T.noon, all: g[0] < D.T.noon && g[1] > D.T.noon })
      for (const g of D.blue) iv.push({ k: 'blue', a: g[0], b: g[1], am: g[0] < D.T.noon })
    }
    iv.sort((x, y) => x.a - y.a)
    const inNow = iv.find((v) => v.a <= now && now < v.b)
    if (inNow) return { now: inNow, next: iv.find((v) => v.a >= inNow.b - 6e4 && v !== inNow) }
    return { next: iv.find((v) => v.a > now) }
  }
  const ivName = (v) => `${v.all ? 'Midday' : v.am ? 'Morning' : 'Evening'} ${v.k === 'gold' ? 'golden' : 'blue'} hour`

  function heroHTML(p, D, now) {
    return `<section class="hero"><div class="stars"></div>
<div class="htop"><div class="hrow"><span class="ph"><i></i><span data-h="ph"></span></span><span class="hclock" data-h="clock"></span></div>
<div class="lb" data-h="lb"></div><div class="big" data-h="big"></div><div class="sub" data-h="sub"></div><div class="prog"><i></i></div></div>
<div class="dialw"><canvas aria-label="The sun's altitude through the day — drag to explore"></canvas>${dayOff === 0 && !compact ? '<div class="hint">Drag to explore ⟷</div>' : ''}<div class="tip"></div></div>
<div class="rs"><div><small>${ic(I.rise)}Sunrise</small><b>${ok(D.rise) ? tm(D.rise, p.tz) : '—'}</b></div><div><small>${ic(I.noon)}Noon</small><b>${tm(D.T.noon, p.tz)}</b></div><div><small>${ic(I.set)}Sunset</small><b>${ok(D.set) ? tm(D.set, p.tz) : '—'}</b></div></div></section>`
  }

  function paintHero() {
    const p = current(); if (!p) return
    const hero = scroll.querySelector('.hero'); if (!hero) return
    const now = Date.now(), D = dayFor(p, dayOff)
    const q = (k) => hero.querySelector(`[data-h="${k}"]`)
    const tView = scrubT ?? (dayOff === 0 ? now : D.start + (now - dayFor(p, 0).start))
    const pos = sunPos(tView, p.lat, p.lon), ph = phaseOf(pos.alt)
    const sky = skyAt(pos.alt)
    hero.style.setProperty('--sky0', sky[0]); hero.style.setProperty('--sky1', sky[1]); hero.style.setProperty('--sky2', sky[2])
    hero.style.setProperty('--starA', String(Math.max(0, Math.min(1, (-pos.alt - 4) / 8))))
    hero.style.setProperty('--phc', PH[ph].c())
    hero.classList.toggle('golden', ph === 'gold' && !reduced)
    hero.classList.toggle('scrub', scrubT != null)
    q('ph').textContent = PH[ph].n
    const away = p.tz !== DEVICE_TZ
    q('clock').textContent = compact ? p.name : (scrubT != null ? (dayOff === 0 ? 'Let go to see now' : '') : dayOff === 0 ? `${tm(now, p.tz)}${away ? ' there' : ''}` : '')
    const prog = hero.querySelector('.prog')
    let lb = '', big = '', sub = '', pr = null
    if (scrubT != null) {
      // exploring: the hero describes the moment under the finger, not the live countdown
      const gap = scrubT - now
      lb = dayOff !== 0 ? `On ${fmtDayMed.format(dateOf(p, dayOff).label)}` : Math.abs(gap) < 6e4 ? 'Right now' : gap > 0 ? `In ${dur(gap)}` : `${dur(-gap)} ago`
      big = `${tmShort(scrubT, p.tz)}<small>${tm(scrubT, p.tz).slice(-2)}</small>`
      sub = `Sun ${nf1.format(pos.alt)}° · ${compass(pos.az)} ${Math.round(pos.az)}°`
    } else if (dayOff === 0) {
      const st = heroState(p, now)
      if (st.now) {
        const v = st.now
        lb = `${ivName(v)} · now`
        big = `${dur(v.b - now, true)}<small>left</small>`
        sub = `${range(v.a, v.b, p.tz)}${st.next && st.next.a - v.b < 6e4 ? ` · then ${st.next.k === 'gold' ? 'golden' : 'blue'} hour` : ''}`
        pr = (now - v.a) / (v.b - v.a)
      } else if (st.next) {
        const v = st.next
        lb = `${ivName(v)} in`
        big = dur(v.a - now, true)
        const extra = v.k === 'gold' && !v.am && ok(D.set) && D.set > now ? ` · sunset ${tm(D.set, p.tz)}` : ''
        sub = `${dayDiff(v.a, now, p.tz)}${range(v.a, v.b, p.tz)}${extra}`
      } else {
        lb = D.noonAlt > 6 ? 'Midnight sun' : 'Polar night'
        big = 'No golden hour'
        sub = D.noonAlt > 6 ? 'The sun stays high all day and night' : 'The sun stays below the horizon'
      }
    } else {
      const v = D.gold.find((g) => g[0] >= D.T.noon) || D.gold[0]
      if (v) {
        lb = `${v[0] >= D.T.noon ? 'Evening' : 'Morning'} golden hour`
        big = `${tmShort(v[0], p.tz)}<small>${tm(v[0], p.tz).slice(-2)}</small>`
        sub = `Until ${tm(v[1], p.tz)} · ${dur(v[1] - v[0])} of warm light`
      } else {
        lb = D.noonAlt > 6 ? 'Midnight sun' : 'Polar night'
        big = 'No golden hour'
        sub = D.noonAlt > 6 ? 'The sun never dips below +6°' : 'The sun never climbs above −4°'
      }
    }
    q('lb').textContent = lb
    q('big').innerHTML = big
    q('sub').textContent = sub
    const wasOn = prog.classList.contains('on')
    prog.classList.toggle('on', pr != null)
    if (compact && wasOn !== (pr != null)) sizeDial()
    if (pr != null) prog.querySelector('i').style.width = `${Math.round(Math.max(0, Math.min(1, pr)) * 100)}%`
  }
  function dayDiff(t, now, tz) {
    const a = parts(t, tz), b = parts(now, tz)
    const d = Math.round((Date.UTC(a.y, a.m - 1, a.d) - Date.UTC(b.y, b.m - 1, b.d)) / DAY)
    return d === 1 ? 'Tomorrow, ' : d > 1 ? `${fmtWk.format(Date.UTC(a.y, a.m - 1, a.d, 12))}, ` : ''
  }

  // the sun dial: altitude through the place-local day
  let dialW = 0, dialH = 0
  function sizeDial() {
    if (!canvas) return
    const w = Math.round(canvas.parentElement.clientWidth || 340)
    let h = 172
    if (compact) {
      // the card shows only the hero: give the dial whatever height the rest leaves
      const hero = canvas.closest('.hero'), avail = (root.clientHeight || 300) - 16
      const other = hero ? hero.offsetHeight - canvas.offsetHeight : 190
      h = Math.max(56, Math.min(190, Math.floor(avail - other)))
    }
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    if (w === dialW && h === dialH && canvas.width === Math.round(w * dpr)) return
    dialW = w; dialH = h
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr)
    canvas.style.height = h + 'px'
    drawDial()
  }
  function drawDial() {
    const p = current(); if (!canvas || !p || !dialW) return
    const g = canvas.getContext('2d'); if (!g) return
    const dpr = canvas.width / dialW, W = dialW, Hh = dialH
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, Hh)
    const D = dayFor(p, dayOff), cv = D.curve, now = Date.now()
    const top = compact ? 10 : 30, bot = compact ? 16 : 22, L = 14, R = 14
    const aMax = Math.max(D.noonAlt, 18) + 4, aMin = -Math.max(18, Math.min(32, aMax * 0.5))
    const X = (t) => L + (W - L - R) * (t - D.start) / (D.end - D.start)
    const Y = (a) => top + (Hh - top - bot) * (aMax - Math.max(aMin, Math.min(aMax, a))) / (aMax - aMin)
    const y0 = Y(0)
    // ground below the horizon
    const gg = g.createLinearGradient(0, y0, 0, Hh)
    gg.addColorStop(0, 'rgba(4,8,26,.16)'); gg.addColorStop(1, 'rgba(4,8,26,.42)')
    g.fillStyle = gg; g.fillRect(0, y0, W, Hh - y0)
    // magic-hour columns
    const band = (iv, col, al) => {
      for (const [a, b] of iv) {
        const xa = Math.max(L, X(a)), xb = Math.min(W - R, X(b)); if (xb <= xa) continue
        const lg = g.createLinearGradient(0, top - 10, 0, Hh)
        lg.addColorStop(0, `rgba(${col},0)`); lg.addColorStop(0.55, `rgba(${col},${al})`); lg.addColorStop(1, `rgba(${col},${al * 0.6})`)
        g.fillStyle = lg; g.fillRect(xa, top - 10, xb - xa, Hh - top + 10)
      }
    }
    band(D.blue, '140,165,255', 0.32)
    band(D.gold, '255,196,98', 0.36)
    // horizon + altitude guides
    g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1
    g.beginPath(); g.moveTo(0, y0 + 0.5); g.lineTo(W, y0 + 0.5); g.stroke()
    g.setLineDash([2, 4]); g.strokeStyle = 'rgba(255,255,255,.22)'
    for (const a of [6, -6]) { const y = Y(a) + 0.5; g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke() }
    g.setLineDash([])
    // hour ticks
    if (!compact) {
      g.fillStyle = 'rgba(255,255,255,.72)'; g.font = '700 10.5px -apple-system,system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'alphabetic'
      for (const h of [0, 6, 12, 18, 24]) {
        const t = zonedFromStart(D, h, p.tz), x = Math.max(L + 10, Math.min(W - R - 10, X(t)))
        g.fillText(h === 0 || h === 24 ? '12a' : h === 12 ? '12p' : h === 6 ? '6a' : '6p', x, Hh - 6)
        g.fillRect(X(t) - 0.5, y0 - 3, 1, 6)
      }
    }
    // the curve, then golden/blue segments on top
    const path = (from, to) => { g.beginPath(); for (let i = from; i <= to; i++) { const x = X(cv[i].t), y = Y(cv[i].alt); i === from ? g.moveTo(x, y) : g.lineTo(x, y) } }
    g.lineJoin = 'round'; g.lineCap = 'round'
    g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = 2
    path(0, cv.length - 1); g.stroke()
    const seg = (test, col, w) => {
      g.strokeStyle = col; g.lineWidth = w
      let s = -1
      for (let i = 0; i <= cv.length; i++) {
        const inn = i < cv.length && test(cv[i].alt)
        if (inn && s < 0) s = Math.max(0, i - 1)
        if (!inn && s >= 0) { path(s, Math.min(cv.length - 1, i)); g.stroke(); s = -1 }
      }
    }
    seg((a) => a >= 6, 'rgba(255,255,255,.95)', 3)
    seg((a) => a >= -6 && a < -4, '#b9c6ff', 4)
    seg((a) => a >= -4 && a < 6, '#ffd27c', 4.5)
    // sunrise / sunset pips on the horizon
    for (const t of [D.rise, D.set]) if (ok(t)) { g.fillStyle = '#fff'; g.beginPath(); g.arc(X(t), y0, 3, 0, Math.PI * 2); g.fill() }
    // the sun (now, intro sweep, or scrub)
    let tSun = scrubT
    if (tSun == null && dayOff === 0) tSun = intro < 1 ? (ok(D.rise) ? D.rise : D.start) + (now - (ok(D.rise) ? D.rise : D.start)) * ease(intro) : now
    if (tSun != null && tSun >= D.start && tSun <= D.end) {
      const s = sunPos(tSun, p.lat, p.lon), x = X(tSun), y = Y(s.alt)
      g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1; g.setLineDash([3, 4])
      g.beginPath(); g.moveTo(x + 0.5, top - 12); g.lineTo(x + 0.5, Hh - bot + 2); g.stroke(); g.setLineDash([])
      if (s.alt > -1) {
        const rg = g.createRadialGradient(x, y, 0, x, y, 30)
        rg.addColorStop(0, 'rgba(255,240,200,.95)'); rg.addColorStop(0.3, 'rgba(255,200,110,.55)'); rg.addColorStop(1, 'rgba(255,180,90,0)')
        g.fillStyle = rg; g.beginPath(); g.arc(x, y, 30, 0, Math.PI * 2); g.fill()
        g.fillStyle = '#fffaf0'; g.beginPath(); g.arc(x, y, 7.5, 0, Math.PI * 2); g.fill()
      } else {
        g.fillStyle = 'rgba(20,28,70,.6)'; g.beginPath(); g.arc(x, y, 7.5, 0, Math.PI * 2); g.fill()
        g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.stroke()
      }
    }
  }
  const ease = (t) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3)
  function zonedFromStart(D, h, tz) { if (h === 24) return D.end; const q = parts(D.start + 3 * 36e5, tz); return zoned(q.y, q.m, q.d, h, 0, tz) }

  // one rAF loop: the intro sweep and scrub redraws; idle otherwise
  let raf = 0, introT0 = 0, dirty = false, introSafe = 0
  function kick() { if (!raf && !ctx.paused) raf = requestAnimationFrame(frame) }
  function frame(ts) {
    raf = 0
    if (ctx.paused) return
    let more = false
    if (intro < 1) {
      if (!introT0) introT0 = ts
      intro = reduced ? 1 : Math.min(1, (ts - introT0) / 1100)
      more = intro < 1; dirty = true
    }
    if (dirty) { dirty = false; drawDial() }
    if (more) kick()
  }
  cleanups.push(() => { if (raf) cancelAnimationFrame(raf); clearTimeout(introSafe) })
  function startIntro() {
    introT0 = 0
    if (reduced || dayOff !== 0) { intro = 1; drawDial(); return }
    intro = 0; kick()
    // headless / throttled rAF: land on the final frame anyway
    clearTimeout(introSafe); introSafe = setTimeout(() => { if (intro < 1) { intro = 1; drawDial() } }, 1500)
  }

  function bindDial() {
    const w = canvas.parentElement
    let id = null, x0 = 0, y0 = 0, active = false, tapT = 0
    cleanups.push(() => clearTimeout(tapT))
    const tAt = (cx) => {
      const p = current(), D = dayFor(p, dayOff), r = canvas.getBoundingClientRect()
      const f = Math.max(0, Math.min(1, (cx - r.left - 14) / (r.width - 28)))
      return D.start + (D.end - D.start) * f
    }
    const show = (cx) => {
      const p = current(); scrubT = tAt(cx)
      const s = sunPos(scrubT, p.lat, p.lon), r = canvas.getBoundingClientRect()
      tipEl.innerHTML = `${esc(tm(scrubT, p.tz))} <span>· ${esc(PH[phaseOf(s.alt)].n)}</span>`
      const half = (tipEl.offsetWidth || 150) / 2 + 8
      tipEl.style.left = `${Math.max(half, Math.min(r.width - half, cx - r.left))}px`
      tipEl.classList.add('on')
      paintHero(); dirty = true; kick()
      const hint = scroll.querySelector('.hint'); if (hint) hint.style.opacity = '0'
    }
    const end = () => { if (id == null) return; id = null; active = false; scrubT = null; tipEl.classList.remove('on'); paintHero(); dirty = true; kick() }
    w.addEventListener('pointerdown', (e) => { clearTimeout(tapT); id = e.pointerId; x0 = e.clientX; y0 = e.clientY; active = e.pointerType === 'mouse'; if (active) show(e.clientX) })
    w.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return
      if (!active) {
        const dx = Math.abs(e.clientX - x0), dy = Math.abs(e.clientY - y0)
        if (dy > 10 && dy > dx) { id = null; return }
        if (dx > 6) { active = true; try { w.setPointerCapture(id) } catch {} } else return
      }
      show(e.clientX)
    })
    w.addEventListener('pointerup', (e) => {
      if (e.pointerId !== id) return
      if (active) { end(); return }
      // a tap peeks at that moment for a second, then the sun returns to now
      show(e.clientX); clearTimeout(tapT); tapT = setTimeout(end, 1600)
    })
    w.addEventListener('pointercancel', end)
  }

  function tilesHTML(p, D, now) {
    const slot = (am) => {
      const g = D.gold.find((v) => (v[0] < D.T.noon) === am), b = D.blue.find((v) => (v[0] < D.T.noon) === am)
      const one = (k, v, label) => {
        if (!v) {
          const lowAll = k === 'gold' && !am && D.gold.some((x) => x[0] < D.T.noon && x[1] > D.T.noon)
          return `<div class="band ${k} none" style="--bc:var(--${k})"><span><i></i>${label}</span><b>${lowAll ? 'One midday window — see Morning' : k === 'gold' ? 'No golden hour' : 'No blue hour'}</b></div>`
        }
        const isNow = dayOff === 0 && v[0] <= now && now < v[1]
        return `<div class="band ${k}${isNow ? ' now' : ''}" style="--bc:var(--${k})"><span><i></i>${label}<u>${dur(v[1] - v[0])}</u></span><b>${range(v[0], v[1], p.tz)}</b></div>`
      }
      const bands = am ? one('blue', b, 'Blue') + one('gold', g, 'Golden') : one('gold', g, 'Golden') + one('blue', b, 'Blue')
      return `<div class="mt" style="animation-delay:${am ? 0 : 60}ms"><small>${ic(am ? I.rise : I.set)}${am ? 'Morning' : 'Evening'}</small>${bands}</div>`
    }
    return `<div class="mh">${slot(true)}${slot(false)}</div>`
  }

  function timelineHTML(p, D, now) {
    const E = events(D)
    if (!E.length) return ''
    const nextI = dayOff === 0 ? E.findIndex((e) => e.t > now) : -1
    const icon = (k) => (k === 'rise' ? ic(I.rise) : k === 'set' ? ic(I.set) : k === 'noon' ? ic(I.noon) : '<i></i>')
    const col = (k) => ({ gold: C.gold, blue: C.blue, rise: C.ac, set: C.ac, noon: C.gold, day: C.mu, naut: '#6a76b8', astro: '#4b5394', night: dark ? '#7b80b0' : '#3a3f6e' }[k] || C.mu)
    return `<div class="sec" data-sec="tl"><div class="sh"><h2>The day’s light</h2><span>${esc(tzLabel(p, D.start + 12 * 36e5))}</span></div><div class="card"><div class="tl">${E.map((e, i) => {
      const cls = dayOff === 0 && e.t <= now ? ' past' : i === nextI ? ' next' : ''
      return `<div class="ev${cls}" style="--ec:${col(e.k)};animation-delay:${Math.min(i, 10) * 30}ms"><span class="dot">${icon(e.k)}</span><div class="ex"><b>${esc(e.n)}${i === nextI ? '<em>Next</em>' : ''}</b><span>${esc(e.note)}</span></div><div class="et">${tm(e.t, p.tz)}${i === nextI ? `<small>in ${dur(e.t - now)}</small>` : ''}</div></div>`
    }).join('')}</div></div></div>`
  }
  function tzLabel(p, at = Date.now()) {
    try { const o = F(p.tz, 'off').formatToParts(at).find((x) => x.type === 'timeZoneName'); return p.tz === DEVICE_TZ ? `Your time · ${o?.value || ''}` : `Local time · ${o?.value || p.tz}` } catch { return 'Local time' }
  }

  function compassHTML(p, D, now) {
    const S = 156, cx = S / 2, cy = S / 2, Rr = 62
    const P = (alt, az) => { const r = Rr * (1 - Math.max(0, alt) / 90); return [cx + r * Math.sin(az * RAD), cy - r * Math.cos(az * RAD)] }
    const segs = []
    let cur = null
    for (const s of D.curve) {
      if (s.alt < 0) { cur = null; continue }
      const k = s.alt < 6 ? 'g' : 'd'
      if (!cur || cur.k !== k) { const prev = cur ? cur.pts[cur.pts.length - 1] : null; cur = { k, pts: prev ? [prev] : [] }; segs.push(cur) }
      cur.pts.push(P(s.alt, s.az))
    }
    const line = (pts) => pts.map((q, i) => `${i ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join('')
    const ring = (alt) => `<circle cx="${cx}" cy="${cy}" r="${(Rr * (1 - alt / 90)).toFixed(1)}" fill="none" stroke="${C.track}" stroke-width="1" ${alt ? 'stroke-dasharray="2 4"' : ''}/>`
    const lab = (t, az) => { const [x, y] = [cx + (Rr + 11) * Math.sin(az * RAD), cy - (Rr + 11) * Math.cos(az * RAD)]; return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="800" fill="${t === 'N' ? C.ac : C.mu}">${t}</text>` }
    const pip = (az, fill) => { if (!ok(az)) return ''; const [x, y] = P(0, az); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${fill}" stroke="${C.sf}" stroke-width="2"/>` }
    let sun = ''
    if (dayOff === 0) { const s = sunPos(now, p.lat, p.lon); if (s.alt > 0) { const [x, y] = P(s.alt, s.az); sun = `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="11" fill="${C.gold}" opacity=".25"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="${C.gold}" stroke="${C.sf}" stroke-width="2"/>` } }
    const svg = `<svg viewBox="0 0 ${S} ${S}" role="img" aria-label="Sun path over the compass">
<circle cx="${cx}" cy="${cy}" r="${Rr}" fill="${dark ? mix(C.sf, C.blue, 0.06) : mix('#ffffff', C.gold, 0.06)}"/>${ring(0)}${ring(30)}${ring(60)}
<path d="M${cx} ${cy - Rr}V${cy + Rr}M${cx - Rr} ${cy}H${cx + Rr}" stroke="${C.track}" stroke-width="1"/>
${segs.map((s) => `<path d="${line(s.pts)}" fill="none" stroke="${s.k === 'g' ? C.gold : C.ac}" stroke-width="${s.k === 'g' ? 5 : 3.5}" stroke-linecap="round" stroke-linejoin="round"/>`).join('')}
${pip(D.riseAz, C.ac)}${pip(D.setAz, C.blue)}${sun}${lab('N', 0)}${lab('E', 90)}${lab('S', 180)}${lab('W', 270)}</svg>`
    const nowPos = dayOff === 0 ? sunPos(now, p.lat, p.lon) : null
    return `<div class="sec" data-sec="cmp"><div class="sh"><h2>Where the sun goes</h2><span>Aim your shot</span></div><div class="card cmp">${svg}<div class="cst">
<div><small>${ic(I.rise)}Rises</small><b>${ok(D.riseAz) ? `${compass(D.riseAz)}<u>${Math.round(D.riseAz)}°</u>` : '—'}</b></div>
<div><small>${ic(I.set)}Sets</small><b>${ok(D.setAz) ? `${compass(D.setAz)}<u>${Math.round(D.setAz)}°</u>` : '—'}</b></div>
<div><small>${ic(I.noon)}${nowPos ? 'Right now' : 'At noon'}</small><b>${nowPos ? `${nf1.format(nowPos.alt)}°<u>${compass(nowPos.az)}</u>` : `${nf1.format(D.noonAlt)}°<u>high</u>`}</b></div></div></div></div>`
  }

  const yearCache = new Map()
  function yearOf(p, y) {
    const k = `${p.lat},${p.lon},${p.tz},${y}`
    if (yearCache.has(k)) return yearCache.get(k)
    const pts = []
    for (let i = 0; i < 366; i += 3) {
      const u = new Date(Date.UTC(y, 0, 1 + i, 12)); if (u.getUTCFullYear() !== y) break
      const D = dayData(p, y, u.getUTCMonth() + 1, u.getUTCDate())
      pts.push({ i, len: D.len, label: u.getTime() })
    }
    let mx = pts[0], mn = pts[0]
    for (const q of pts) { if (q.len > mx.len) mx = q; if (q.len < mn.len) mn = q }
    const out = { pts, mx, mn }
    if (yearCache.size > 8) yearCache.delete(yearCache.keys().next().value)
    yearCache.set(k, out)
    return out
  }
  function daylightHTML(p, D) {
    const q = dateOf(p, dayOff), prev = dayFor(p, dayOff - 1)
    const dlt = (D.len - prev.len) / 1000
    const dTxt = Math.abs(dlt) < 1 ? 'Same as yesterday' : `${dlt > 0 ? '+' : '−'}${Math.floor(Math.abs(dlt) / 60)}m ${String(Math.round(Math.abs(dlt) % 60)).padStart(2, '0')}s vs yesterday`
    const Y = yearOf(p, q.y), W = 320, Hh = 84, n = Y.pts.length
    const lo = Math.max(0, Y.mn.len - 36e5), hi = Math.min(DAY, Y.mx.len + 36e5), span = Math.max(36e5, hi - lo)
    const xs = (i) => (i / 365) * W, ys = (len) => 6 + (Hh - 12) * (1 - (len - lo) / span)
    const showMid = DAY / 2 > lo && DAY / 2 < hi
    const line = Y.pts.map((pt, j) => `${j ? 'L' : 'M'}${xs(pt.i).toFixed(1)} ${ys(pt.len).toFixed(1)}`).join('')
    const doy = Math.round((Date.UTC(q.y, q.m - 1, q.d) - Date.UTC(q.y, 0, 1)) / DAY)
    const months = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
    const grid = months.map((d, i) => `<text x="${(xs(d) + 2).toFixed(1)}" y="${Hh + 12}" font-size="9.5" font-weight="700" fill="${C.mu}">${'JFMAMJJASOND'[i]}</text>`).join('')
    const svg = `<svg viewBox="0 -2 ${W} ${Hh + 16}" role="img" aria-label="Day length through the year">
<defs><linearGradient id="gh-yg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.gold}" stop-opacity=".42"/><stop offset="1" stop-color="${C.gold}" stop-opacity="0"/></linearGradient></defs>
${showMid ? `<line x1="0" x2="${W}" y1="${ys(DAY / 2).toFixed(1)}" y2="${ys(DAY / 2).toFixed(1)}" stroke="${C.track}" stroke-dasharray="2 4"/>
<text x="${W}" y="${(ys(DAY / 2) - 4).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="700" fill="${C.mu}">12h</text>` : ''}
${n ? `<path d="${line}L${xs(Y.pts[n - 1].i).toFixed(1)} ${Hh}L0 ${Hh}Z" fill="url(#gh-yg)"/><path d="${line}" fill="none" stroke="${C.ac}" stroke-width="2.4" stroke-linejoin="round"/>` : ''}
<line x1="${xs(doy).toFixed(1)}" x2="${xs(doy).toFixed(1)}" y1="0" y2="${Hh}" stroke="${C.tx}" stroke-opacity=".35" stroke-dasharray="2 3"/>
<circle cx="${xs(doy).toFixed(1)}" cy="${ys(D.len).toFixed(1)}" r="5" fill="${C.ac}" stroke="${C.sf}" stroke-width="2.5"/>${grid}</svg>`
    const cls = Math.abs(dlt) < 1 ? '' : dlt > 0 ? ' up' : ' dn2'
    return `<div class="sec"><div class="sh"><h2>Daylight</h2><span>${q.y}</span></div><div class="card">
<div class="dl"><div><div class="psub" style="margin:0">${ok(D.rise) ? `Sunrise to sunset, ${esc(fmtDayMed.format(q.label))}` : esc(fmtDayMed.format(q.label))}</div><div class="v">${D.len >= DAY ? '24h' : dur(D.len)}</div></div><span class="d${cls}">${dTxt}</span></div>
<div class="yr">${svg}</div>
<div class="yrl"><div><small>Longest · ${fmtMd.format(Y.mx.label)}</small><b>${Y.mx.len >= DAY ? '24h' : dur(Y.mx.len)}</b></div><div><small>Shortest · ${fmtMd.format(Y.mn.label)}</small><b>${Y.mn.len <= 0 ? 'No sun' : dur(Y.mn.len)}</b></div></div></div></div>`
  }

  function weekHTML(p) {
    // each bar zooms on the same 4-hour evening window, so the drift of the light reads at a glance
    const base = dayOff > 0 ? dayOff : 0
    const mins = (t) => { const q = parts(t, p.tz); return q.h * 60 + q.mi + q.s / 60 }
    const D0 = dayFor(p, base), g0 = D0.gold.find((v) => v[0] >= D0.T.noon)
    const W0 = g0 ? Math.floor(mins(g0[0]) / 60) * 60 - 60 : 15 * 60, W1 = W0 + 240
    const X = (m) => Math.max(0, Math.min(100, ((m - W0) / (W1 - W0)) * 100))
    const seg = (a, b, col) => { const l = X(a), r = X(b); return r > l ? `<i style="left:${l.toFixed(1)}%;width:${(r - l).toFixed(1)}%;background:${col}"></i>` : '' }
    const hl = (m) => { const h = Math.floor(m / 60) % 24; return `${h % 12 || 12}${h < 12 ? 'a' : 'p'}` }
    const rows = []
    for (let o = 0; o < 7; o++) {
      const off = base + o
      const q = dateOf(p, off), D = dayFor(p, off)
      const g = D.gold.find((v) => v[0] >= D.T.noon), bl = D.blue.find((v) => v[0] >= D.T.noon)
      let bar = ''
      if (g) {
        const gs = mins(g[0]), ge = gs + (g[1] - g[0]) / 6e4
        const be = bl ? ge + (bl[1] - bl[0]) / 6e4 : ge
        bar = seg(W0, gs, C.gold + '40') + seg(gs, ge, C.gold) + seg(ge, be, C.blue) + seg(be, W1, dark ? '#2a2f55' : '#3a3f6e')
        if (ok(D.set) && D.set > g[0] && D.set < g[1]) { const x = X(gs + (D.set - g[0]) / 6e4); bar += `<i style="left:${x.toFixed(1)}%;width:2px;margin-left:-1px;background:#fff;opacity:.9"></i>` }
      }
      rows.push(`<button class="wk${off === dayOff ? ' on' : ''}" data-day="${off}" style="animation-delay:${o * 35}ms"><div class="wd"><b>${off === 0 ? 'Today' : fmtWk.format(q.label)}</b><span>${fmtMd.format(q.label)}</span></div>
<div class="wb">${bar}</div>
<div class="wt">${g ? tm(g[0], p.tz) : '—'}<small>${g ? dur(g[1] - g[0]) + ' of gold' : 'no evening gold'}</small></div></button>`)
    }
    const axis = [0, 60, 120, 180, 240].map((d) => `<span style="left:${(d / 240 * 100).toFixed(1)}%">${hl(W0 + d)}</span>`).join('')
    return `<div class="sec"><div class="sh"><h2>Week ahead</h2><span>Evening light</span></div><div class="card wks" style="padding:8px">
<div class="wk wax"><div></div><div class="ax">${axis}</div><div></div></div>${rows.join('')}
<div class="wlg"><span><i style="background:${C.gold}"></i>Golden</span><span><i style="background:${C.blue}"></i>Blue</span><span><i style="background:#fff;border:1px solid var(--hair)"></i>Sunset</span></div></div></div>`
  }

  function emptyHTML() {
    return `<div class="empty"><div class="sunb"></div><b>Where are you shooting?</b><p>Pick a place to see its golden and blue hours, sunrise, sunset and where the sun goes.</p>
<button class="cta" data-act="places">${ic(I.search)}Find a place</button>
<div class="cities">${POPULAR.map((n) => `<button class="city" data-city="${esc(n)}">${esc(n)}</button>`).join('')}</div>
<button class="tryex" data-act="examples">Try an example</button></div>`
  }

  function renderAll(fresh) {
    if (!loaded) return
    const p = current(), now = Date.now()
    const keep = scroll.scrollTop
    if (!p) {
      scroll.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">Golden Hour</div><div class="place"><h1>Light planner</h1></div></div></div>${emptyHTML()}`
      canvas = null
      return
    }
    const D = dayFor(p, dayOff), q = dateOf(p, dayOff)
    const all = sorted(), samples = all.filter((x) => x.sample)
    scroll.innerHTML = `
<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtDayLong.format(q.label))}</div>
<button class="place" data-act="places" aria-label="Change place"><h1>${esc(p.name)}</h1>${ic(I.chev)}</button>
<div class="psub">${esc([p.sub, coord(p.lat, p.lon)].filter(Boolean).join(' · '))}</div></div>
<button class="iconbtn" data-act="places" aria-label="Add a place">${ic(I.plus)}</button></div>
${all.length > 1 ? `<div class="chips">${all.map((x) => `<button class="chip${x.id === p.id ? ' on' : ''}" data-sel="${esc(x.id)}">${esc(x.name)}${x.sample ? '<em>Example</em>' : ''}</button>`).join('')}</div>` : ''}
<div class="dnav"><button class="dn" data-step="-1" aria-label="Previous day" ${dayOff <= -365 ? 'disabled' : ''}>${ic(I.chevL)}</button>
<div class="dlab"><b>${dayOff === 0 ? 'Today' : dayOff === 1 ? 'Tomorrow' : dayOff === -1 ? 'Yesterday' : esc(fmtDayMed.format(q.label))}</b>${dayOff === 0 ? `<span>${esc(fmtDayMed.format(q.label))}</span>` : '<button class="today" data-act="today">Back to today</button>'}</div>
<button class="dn" data-step="1" aria-label="Next day" ${dayOff >= 365 ? 'disabled' : ''}>${ic(I.chevR)}</button></div>
${heroHTML(p, D, now)}
${samples.length ? `<div class="banner"><p><b>${samples.length === 1 ? 'Example place.' : 'Example places.'}</b> Add your own spot to plan your light.</p><button class="clr" data-act="clear-ex">Remove</button></div>` : ''}
${tilesHTML(p, D, now)}
${timelineHTML(p, D, now)}
${compassHTML(p, D, now)}
${daylightHTML(p, D)}
${weekHTML(p)}
<p class="note">Computed on your device for ${esc(coord(p.lat, p.lon))}. Golden hour: sun from −4° to +6°; blue hour: −6° to −4°. Terrain and weather can shift what you see.</p>`
    canvas = scroll.querySelector('.dialw canvas'); tipEl = scroll.querySelector('.tip')
    dialW = 0
    bindDial()
    paintHero()
    sizeDial()
    if (fresh) { scroll.scrollTop = 0; startIntro() } else { scroll.scrollTop = keep; intro = 1; drawDial() }
    lastMinute = Math.floor(now / 6e4)
    const chip = scroll.querySelector('.chip.on'); if (chip && fresh) chip.scrollIntoView?.({ inline: 'center', block: 'nearest' })
    if (fresh) scroll.scrollTop = 0
    nowRef = dateOf(p, 0).label
  }

  // ───────────────────────── interactions ─────────────────────────
  scroll.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return
    const act = b.dataset.act
    if (act === 'retry') { scroll.innerHTML = '<div class="sk" style="height:380px;margin-top:40px;border-radius:28px"></div>'; load(); return }
    if (act === 'places') { openSheet(); return }
    if (act === 'today') { dayOff = 0; renderAll(true); return }
    if (act === 'examples') { seedExamples(); renderAll(true); return }
    if (act === 'clear-ex') {
      const gone = sorted().filter((x) => x.sample)
      gone.forEach((x) => { places.delete(x.id); del(x.id) })
      if (!places.get(sel)) { const f = sorted()[0]; sel = f ? f.id : null; try { ctx.setState({ sel }) } catch {} }
      renderAll(true)
      toast(`Removed ${gone.length} example${gone.length === 1 ? '' : 's'}`, () => { gone.forEach((x) => { places.set(x.id, x); put(x) }); if (!sel) select(gone[0].id); renderAll(true) })
      return
    }
    if (b.dataset.city) { const c = CITIES.find((x) => x.name === b.dataset.city); const p = c && addPlace(c); if (p) { select(p.id); renderAll(true); toast(`Added ${p.name}`) } return }
    if (b.dataset.sel) { if (b.dataset.sel !== sel) { select(b.dataset.sel); renderAll(true) } return }
    if (b.dataset.step) { dayOff = Math.max(-365, Math.min(365, dayOff + Number(b.dataset.step))); renderAll(false); return }
    if (b.dataset.day != null) { dayOff = Number(b.dataset.day); renderAll(false); const h = scroll.querySelector('.dnav'); if (h) scroll.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); return }
  })

  // ───────────────────────── places sheet ─────────────────────────
  let closeT = 0, q = '', results = null, searching = false, searchErr = '', sTimer = 0, sSeq = 0
  function openSheet() {
    q = ''; results = null; searchErr = ''; sinput.value = ''
    paintSheet()
    clearTimeout(closeT)
    toastEl.classList.remove('on')
    layer.classList.add('show')
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
    setTimeout(() => layer.classList.add('open'), 40)
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    try { document.activeElement?.blur?.() } catch {}
    clearTimeout(closeT); clearTimeout(sTimer); sSeq++
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, 340)
  }
  cleanups.push(() => { clearTimeout(closeT); clearTimeout(sTimer) })
  const peek = (c) => {
    // tonight's golden hour, so search results already tell you something
    try {
      const pl = { lat: c.lat, lon: c.lon, tz: validTz(c.tz) ? c.tz : DEVICE_TZ }
      const D = dayFor(pl, 0), g = D.gold.find((v) => v[0] >= D.T.noon)
      return g ? `<div class="rt"><small>${tm(g[0], pl.tz)}</small>golden hour</div>` : ''
    } catch { return '' }
  }
  function paintSheet() {
    const now = Date.now()
    const term = q.trim().toLowerCase()
    let h = ''
    if (term) {
      const local = CITIES.filter((c) => (c.name + ' ' + c.sub).toLowerCase().includes(term)).slice(0, 4)
      if (local.length) h += `<span class="lbl">Popular</span><div class="pls">${local.map((c) => `<button class="res" data-city="${esc(c.name)}"><span class="pi">${ic(I.pin)}</span><div class="px"><b>${esc(c.name)}</b><span>${esc(c.sub)}</span></div>${peek(c)}</button>`).join('')}</div>`
      h += '<span class="lbl">Everywhere</span>'
      if (term.length < 2) h += '<div class="smsg">Keep typing…</div>'
      else if (searching) h += '<div class="sk rsk"></div><div class="sk rsk"></div><div class="sk rsk"></div>'
      else if (searchErr) h += `<div class="smsg bad">Search didn’t go through. ${esc(searchErr)}<br><button data-s="retry">Retry</button></div>`
      else if (results && !results.length) h += `<div class="smsg">No places match “${esc(q.trim())}”.</div>`
      else if (results) h += `<div class="pls">${results.map((r, i) => `<button class="res" data-res="${i}"><span class="pi">${ic(I.pin)}</span><div class="px"><b>${esc(r.name)}</b><span>${esc(r.sub)}</span></div>${peek(r)}</button>`).join('')}</div>`
    } else {
      const all = sorted()
      if (all.length) {
        h += `<span class="lbl">Your places</span><div class="pls">${all.map((p) => {
          const D = dayFor(p, 0), g = D.gold.find((v) => v[0] >= D.T.noon)
          return `<div class="plr"><button class="pl${p.id === sel ? ' on' : ''}" data-pick="${esc(p.id)}"><span class="pi">${ic(p.id === sel ? I.check : I.pin)}</span><div class="px"><b>${esc(p.name)}${p.sample ? '<em>Example</em>' : ''}</b><span>${esc(p.sub || coord(p.lat, p.lon))} · ${esc(tm(now, p.tz))}</span></div>${g ? `<div class="rt"><small>${tm(g[0], p.tz)}</small>golden hour</div>` : ''}</button><button class="del" data-rm="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${ic(I.trash)}</button></div>`
        }).join('')}</div>`
      }
      h += `<span class="lbl">Popular spots</span><div class="ccl">${CITIES.filter((c) => !all.some((p) => p.name === c.name)).slice(0, 18).map((c) => `<button class="chip" data-city="${esc(c.name)}">${esc(c.name)}</button>`).join('')}</div>`
      if (!all.some((x) => x.sample)) h += '<div class="smsg" style="padding-top:18px"><button data-s="examples">Add example places</button></div>'
    }
    sbody.innerHTML = h
  }
  async function runSearch() {
    const term = q.trim(), seq = ++sSeq
    if (term.length < 2) { searching = false; results = null; paintSheet(); return }
    searching = true; searchErr = ''; paintSheet()
    try {
      if (!ctx.data?.http) throw new Error('Search isn’t available here — pick a popular spot instead.')
      const res = await ctx.data.http({ url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(term)}&count=8&language=en&format=json`, cacheSeconds: 600 })
      if (seq !== sSeq) return
      if (!res || res.status !== 200) throw new Error(`The place service answered ${res?.status ?? 'nothing'}.`)
      const list = Array.isArray(res.data?.results) ? res.data.results : []
      results = list.filter((r) => ok(Number(r.latitude)) && ok(Number(r.longitude))).map((r) => ({
        name: String(r.name || 'Place'), sub: [r.admin1, r.country].filter(Boolean).join(', '), lat: Number(r.latitude), lon: Number(r.longitude), tz: r.timezone
      }))
    } catch (e) {
      if (seq !== sSeq) return
      searchErr = e?.message || 'Check your connection.'
    }
    searching = false
    paintSheet()
  }
  sinput.addEventListener('input', () => {
    q = sinput.value
    clearTimeout(sTimer); results = null; searchErr = ''
    searching = q.trim().length >= 2
    paintSheet()
    sTimer = setTimeout(runSearch, 380)
  })
  sinput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(sTimer); runSearch(); sinput.blur() } })
  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return
    if (b.dataset.s === 'retry') { runSearch(); return }
    if (b.dataset.s === 'examples') { seedExamples(); closeSheet(); renderAll(true); return }
    const pick = (c) => { const p = addPlace(c); if (p) { select(p.id); closeSheet(); renderAll(true); toast(`${p.name} · ${tm(Date.now(), p.tz)} there`) } }
    if (b.dataset.city) { const c = CITIES.find((x) => x.name === b.dataset.city); if (c) pick(c); return }
    if (b.dataset.res != null) { const r = results?.[Number(b.dataset.res)]; if (r) pick(r); return }
    if (b.dataset.pick) { select(b.dataset.pick); closeSheet(); renderAll(true); return }
    if (b.dataset.rm) {
      const p = places.get(b.dataset.rm); if (!p) return
      places.delete(p.id); del(p.id)
      const wasSel = sel === p.id
      if (wasSel) { const f = sorted()[0]; sel = f ? f.id : null; try { ctx.setState({ sel }) } catch {} }
      paintSheet(); renderAll(wasSel)
      toast(`Removed ${p.name}`, () => { places.set(p.id, p); put(p); if (wasSel) select(p.id); if (layer.classList.contains('show')) paintSheet(); renderAll(true) })
    }
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  app.querySelector('.shd [data-s=close]').addEventListener('click', closeSheet)
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const start = (e) => {
      if (e.target.closest('input,.ccl')) return
      if (!e.target.closest('.grab,.shd') && sbody.scrollTop > 0) return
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

  // ───────────────────────── clock ─────────────────────────
  // 1 s tick for the countdown text; the dial and lists repaint once a minute.
  let timer = 0
  function tick() {
    if (ctx.paused || !loaded) return
    const p = current(); if (!p) return
    const now = Date.now()
    if (nowRef != null && dateOf(p, 0).label !== nowRef) { renderAll(false); return } // midnight rolled over there
    if (scrubT == null) paintHero()
    const m = Math.floor(now / 6e4)
    if (m !== lastMinute) {
      lastMinute = m
      if (dayOff === 0 && !layer.classList.contains('show')) { const y = scroll.scrollTop; renderPartial(); scroll.scrollTop = y }
    }
  }
  function renderPartial() {
    // refresh the time-dependent bits without rebuilding the hero (keeps a scrub alive)
    const p = current(); if (!p) return
    const now = Date.now(), D = dayFor(p, dayOff)
    const swap = (sel2, html) => { const old = scroll.querySelector(sel2); if (!old) return; const t = document.createElement('div'); t.innerHTML = html; const n = t.firstElementChild; if (n) { n.querySelectorAll('*').forEach((x) => { x.style.animation = 'none' }); n.style.animation = 'none'; old.replaceWith(n) } }
    swap('.mh', tilesHTML(p, D, now))
    swap('[data-sec=tl]', timelineHTML(p, D, now))
    swap('[data-sec=cmp]', compassHTML(p, D, now))
    if (scrubT == null) drawDial()
  }
  const startTimer = () => { clearInterval(timer); timer = setInterval(tick, 1000) }
  startTimer()
  const unsub = (f) => { if (typeof f === 'function') cleanups.push(f) }
  unsub(ctx.onPause(() => { clearInterval(timer); timer = 0; if (raf) { cancelAnimationFrame(raf); raf = 0 } }))
  unsub(ctx.onResume(() => { startTimer(); if (loaded) { lastMinute = -1; tick(); if (intro < 1) kick() } }))
  cleanups.push(() => clearInterval(timer))
  unsub(ctx.onThemeChange(() => { applyVars(); if (loaded) renderAll(false) }))

  // ───────────────────────── go ─────────────────────────
  await load()
}
