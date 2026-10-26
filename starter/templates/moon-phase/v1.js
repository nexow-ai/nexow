// nexow:mobile-ready
// Moon — tonight's phase, illumination, rise/set and the coming full and new moons.
//
// Everything is calculated on the device (no network): the Moon's position from a truncated
// Meeus ch. 47 series (≈0.01°), the Sun from the low-precision solar theory, and the instants
// of new/first-quarter/full/last-quarter moons from Meeus ch. 49 (within ~1 minute).
// Rise and set are found by sampling the geocentric altitude every 10 minutes against the
// standard h0 = 0.7275·π − 0.5667° (parallax, refraction and semi-diameter), interpolated.
//
// STORAGE
//   ctx.store  star:<YYYY-MM-DD>  -> { t, name, savedAt }   one key per starred full moon
//              (the UTC date of the full-moon instant), so two devices never conflict.
//   ctx.state  { city, view: 'auto'|'N'|'S' }   UI prefs only.
// The phase dial is a time machine: drag around the ring to move through the cycle, tap a day
// in the strip or the calendar, or step a day with the arrows. "Now" comes back to live.

const RAD = Math.PI / 180
const DAY = 86400000
const SYNODIC = 29.530588861
const DT_SEC = 69.5 // ΔT (TT − UT) for the 2020s, seconds
const jdOf = (ms) => ms / DAY + 2440587.5
const msOf = (jd) => (jd - 2440587.5) * DAY
const n360 = (a) => ((a % 360) + 360) % 360
const sinD = (a) => Math.sin(a * RAD)
const cosD = (a) => Math.cos(a * RAD)

// [coef, D, M, M', F]
const MOON_L = [
  [6288774, 0, 0, 1, 0], [1274027, 2, 0, -1, 0], [658314, 2, 0, 0, 0], [213618, 0, 0, 2, 0],
  [-185116, 0, 1, 0, 0], [-114332, 0, 0, 0, 2], [58793, 2, 0, -2, 0], [57066, 2, -1, -1, 0],
  [53322, 2, 0, 1, 0], [45758, 2, -1, 0, 0], [-40923, 0, 1, -1, 0], [-34720, 1, 0, 0, 0],
  [-30383, 0, 1, 1, 0], [15327, 2, 0, 0, -2], [-12528, 0, 0, 1, 2], [10980, 0, 0, 1, -2],
  [10675, 4, 0, -1, 0], [10034, 0, 0, 3, 0], [8548, 4, 0, -2, 0], [-7888, 2, 1, -1, 0],
  [-6766, 2, 1, 0, 0], [-5163, 1, 0, -1, 0], [4987, 1, 1, 0, 0], [4036, 2, -1, 1, 0]
]
const MOON_R = [
  [-20905355, 0, 0, 1, 0], [-3699111, 2, 0, -1, 0], [-2955968, 2, 0, 0, 0], [-569925, 0, 0, 2, 0],
  [48888, 0, 1, 0, 0], [-3149, 0, 0, 0, 2], [246158, 2, 0, -2, 0], [-152138, 2, -1, -1, 0],
  [-170733, 2, 0, 1, 0], [-204586, 2, -1, 0, 0], [-129620, 0, 1, -1, 0], [108743, 1, 0, 0, 0],
  [104755, 0, 1, 1, 0], [10321, 2, 0, 0, -2], [79661, 0, 0, 1, -2], [-34782, 4, 0, -1, 0],
  [-23210, 0, 0, 3, 0], [-21636, 4, 0, -2, 0], [24208, 2, 1, -1, 0], [30824, 2, 1, 0, 0],
  [-8379, 1, 0, -1, 0], [-16675, 1, 1, 0, 0], [-12831, 2, -1, 1, 0], [-10445, 2, 2, -2, 0]
]
const MOON_B = [
  [5128122, 0, 0, 0, 1], [280602, 0, 0, 1, 1], [277693, 0, 0, 1, -1], [173237, 2, 0, 0, -1],
  [55413, 2, 0, -1, 1], [46271, 2, 0, -1, -1], [32573, 2, 0, 0, 1], [17198, 0, 0, 2, 1],
  [9266, 2, 0, 1, -1], [8822, 0, 0, 2, -1], [8216, 2, -1, 0, -1], [4324, 2, 0, -2, -1],
  [4200, 2, 0, 1, 1], [-3359, 2, 1, 0, -1], [2463, 2, -1, -1, 1], [2211, 2, -1, 0, 1]
]
// Geocentric ecliptic longitude / latitude (deg) and distance (km) of the Moon.
function moonEcl(ms) {
  const T = (jdOf(ms) + DT_SEC / 86400 - 2451545) / 36525
  const Lp = n360(218.3164477 + 481267.88123421 * T)
  const D = n360(297.8501921 + 445267.1114034 * T)
  const M = n360(357.5291092 + 35999.0502909 * T)
  const Mp = n360(134.9633964 + 477198.8675055 * T)
  const F = n360(93.272095 + 483202.0175233 * T)
  const E = 1 - 0.002516 * T
  const ef = (m) => (m === 0 ? 1 : m === 1 || m === -1 ? E : E * E)
  let sl = 0, sr = 0, sb = 0
  for (const [c, d, m, mp, f] of MOON_L) sl += c * ef(m) * sinD(d * D + m * M + mp * Mp + f * F)
  for (const [c, d, m, mp, f] of MOON_R) sr += c * ef(m) * cosD(d * D + m * M + mp * Mp + f * F)
  for (const [c, d, m, mp, f] of MOON_B) sb += c * ef(m) * sinD(d * D + m * M + mp * Mp + f * F)
  const A1 = n360(119.75 + 131.849 * T), A2 = n360(53.09 + 479264.29 * T), A3 = n360(313.45 + 481266.484 * T)
  sl += 3958 * sinD(A1) + 1962 * sinD(Lp - F) + 318 * sinD(A2)
  sb += -2235 * sinD(Lp) + 382 * sinD(A3) + 175 * sinD(A1 - F) + 175 * sinD(A1 + F) + 127 * sinD(Lp - Mp) - 115 * sinD(Lp + Mp)
  return { lon: n360(Lp + sl / 1e6), lat: sb / 1e6, dist: 385000.56 + sr / 1000, T }
}
function sunEcl(T) {
  const L0 = 280.46646 + 36000.76983 * T
  const M = 357.52911 + 35999.05029 * T
  const C = (1.914602 - 0.004817 * T) * sinD(M) + 0.019993 * sinD(2 * M) + 0.000289 * sinD(3 * M)
  return { lon: n360(L0 + C), dist: (1.00014 - 0.016708 * cosD(M) - 0.000139 * cosD(2 * M)) * 149597870.7 }
}
// elong 0..360 (0 new, 180 full), illuminated fraction 0..1, distance km.
function moonPhase(ms) {
  const m = moonEcl(ms), s = sunEcl(m.T)
  const elong = n360(m.lon - s.lon)
  const psi = Math.acos(Math.max(-1, Math.min(1, cosD(m.lat) * cosD(elong))))
  const i = Math.atan2(s.dist * Math.sin(psi), m.dist - s.dist * Math.cos(psi))
  return { elong, frac: (1 + Math.cos(i)) / 2, dist: m.dist, m }
}
// Geocentric altitude / azimuth (deg) for an observer.
function moonAltAz(ms, lat, lng, m = moonEcl(ms)) {
  const e = (23.4393 - 0.013 * m.T) * RAD
  const l = m.lon * RAD, b = m.lat * RAD
  const ra = Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l))
  const dec = Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l))
  const gmst = n360(280.46061837 + 360.98564736629 * (jdOf(ms) - 2451545))
  const H = (gmst + lng) * RAD - ra
  const phi = lat * RAD
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H))
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi))
  return { alt: alt / RAD, az: n360(az / RAD + 180), dist: m.dist }
}
// Meeus ch. 49 — instant (UT ms) of phase q (k fraction .0 new, .25 first q, .5 full, .75 last q).
function phaseAt(k) {
  const q = Math.round((k - Math.floor(k)) * 4) / 4
  const T = k / 1236.85
  const jde = 2451550.09766 + 29.530588861 * k + 0.00015437 * T * T - 0.00000015 * T * T * T
  const E = 1 - 0.002516 * T - 0.0000074 * T * T
  const M = 2.5534 + 29.1053567 * k - 0.0000014 * T * T
  const Mp = 201.5643 + 385.81693528 * k + 0.0107582 * T * T
  const F = 160.7108 + 390.67050284 * k - 0.0016118 * T * T
  const O = 124.7746 - 1.56375588 * k + 0.0020672 * T * T
  const s = sinD
  let c
  if (q === 0 || q === 0.5 || q === 1) {
    const n = q !== 0.5
    c = (n ? -0.4072 : -0.40614) * s(Mp) + (n ? 0.17241 : 0.17302) * E * s(M) + (n ? 0.01608 : 0.01614) * s(2 * Mp) +
      (n ? 0.01039 : 0.01043) * s(2 * F) + (n ? 0.00739 : 0.00734) * E * s(Mp - M) - (n ? 0.00514 : 0.00515) * E * s(Mp + M) +
      (n ? 0.00208 : 0.00209) * E * E * s(2 * M) - 0.00111 * s(Mp - 2 * F) - 0.00057 * s(Mp + 2 * F) + 0.00056 * E * s(2 * Mp + M) -
      0.00042 * s(3 * Mp) + 0.00042 * E * s(M + 2 * F) + 0.00038 * E * s(M - 2 * F) - 0.00024 * E * s(2 * Mp - M) - 0.00017 * s(O) -
      0.00007 * s(Mp + 2 * M) + 0.00004 * s(2 * Mp - 2 * F) + 0.00004 * s(3 * M) + 0.00003 * s(Mp + M - 2 * F) + 0.00003 * s(2 * Mp + 2 * F) -
      0.00003 * s(Mp + M + 2 * F) + 0.00003 * s(Mp - M + 2 * F) - 0.00002 * s(Mp - M - 2 * F) - 0.00002 * s(3 * Mp + M) + 0.00002 * s(4 * Mp)
  } else {
    c = -0.62801 * s(Mp) + 0.17172 * E * s(M) - 0.01183 * E * s(Mp + M) + 0.00862 * s(2 * Mp) + 0.00804 * s(2 * F) +
      0.00454 * E * s(Mp - M) + 0.00204 * E * E * s(2 * M) - 0.0018 * s(Mp - 2 * F) - 0.0007 * s(Mp + 2 * F) - 0.0004 * s(3 * Mp) -
      0.00034 * E * s(2 * Mp - M) + 0.00032 * E * s(M + 2 * F) + 0.00032 * E * s(M - 2 * F) - 0.00028 * E * E * s(Mp + 2 * M) +
      0.00027 * E * s(2 * Mp + M) - 0.00017 * s(O) - 0.00005 * s(Mp - M - 2 * F) + 0.00004 * s(2 * Mp + 2 * F) - 0.00004 * s(Mp + M + 2 * F) +
      0.00004 * s(Mp - 2 * M) + 0.00003 * s(Mp + M - 2 * F) + 0.00003 * s(3 * M) + 0.00002 * s(2 * Mp - 2 * F) + 0.00002 * s(Mp - M + 2 * F) -
      0.00002 * s(3 * Mp + M)
    const W = 0.00306 - 0.00038 * E * cosD(M) + 0.00026 * cosD(Mp) - 0.00002 * cosD(Mp - M) + 0.00002 * cosD(Mp + M) + 0.00002 * cosD(2 * F)
    c += q === 0.25 ? W : -W
  }
  return msOf(jde + c - DT_SEC / 86400)
}
const kNear = (ms) => Math.floor(((jdOf(ms) - 2451545) / 365.25) * 12.3685)
// The principal phases at or after `from`, in order.
function phasesFrom(from, count) {
  let k = kNear(from) - 1
  const out = []
  while (out.length < count) {
    for (const q of [0, 0.25, 0.5, 0.75]) {
      const t = phaseAt(k + q)
      if (t >= from && out.length < count) out.push({ q, t, k: k + q })
    }
    k++
  }
  return out
}
function prevNew(at) {
  let k = kNear(at) + 1
  while (phaseAt(k) > at) k--
  return phaseAt(k)
}

// ───────────────────────── places ─────────────────────────
// [id, name, country, lat, lng, IANA zone] — city centres, plenty for rise/set within a minute or two.
const CITIES = [
  'nyc|New York|United States|40.71|-74.01|America/New_York;la|Los Angeles|United States|34.05|-118.24|America/Los_Angeles',
  'chi|Chicago|United States|41.88|-87.63|America/Chicago;den|Denver|United States|39.74|-104.99|America/Denver',
  'phx|Phoenix|United States|33.45|-112.07|America/Phoenix;sea|Seattle|United States|47.61|-122.33|America/Los_Angeles',
  'mia|Miami|United States|25.76|-80.19|America/New_York;anc|Anchorage|United States|61.22|-149.9|America/Anchorage',
  'hnl|Honolulu|United States|21.31|-157.86|Pacific/Honolulu;tor|Toronto|Canada|43.65|-79.38|America/Toronto',
  'van|Vancouver|Canada|49.28|-123.12|America/Vancouver;mex|Mexico City|Mexico|19.43|-99.13|America/Mexico_City',
  'bog|Bogotá|Colombia|4.71|-74.07|America/Bogota;lim|Lima|Peru|-12.05|-77.04|America/Lima;sao|São Paulo|Brazil|-23.55|-46.63|America/Sao_Paulo',
  'bue|Buenos Aires|Argentina|-34.6|-58.38|America/Argentina/Buenos_Aires;scl|Santiago|Chile|-33.45|-70.67|America/Santiago',
  'rey|Reykjavík|Iceland|64.15|-21.94|Atlantic/Reykjavik;lon|London|United Kingdom|51.51|-0.13|Europe/London;dub|Dublin|Ireland|53.35|-6.26|Europe/Dublin',
  'lis|Lisbon|Portugal|38.72|-9.14|Europe/Lisbon;mad|Madrid|Spain|40.42|-3.7|Europe/Madrid;par|Paris|France|48.86|2.35|Europe/Paris',
  'gva|Geneva|Switzerland|46.2|6.14|Europe/Zurich;zrh|Zurich|Switzerland|47.37|8.54|Europe/Zurich;ams|Amsterdam|Netherlands|52.37|4.9|Europe/Amsterdam',
  'ber|Berlin|Germany|52.52|13.4|Europe/Berlin;rom|Rome|Italy|41.9|12.5|Europe/Rome;sto|Stockholm|Sweden|59.33|18.07|Europe/Stockholm',
  'ath|Athens|Greece|37.98|23.73|Europe/Athens;ist|Istanbul|Türkiye|41.01|28.98|Europe/Istanbul;mow|Moscow|Russia|55.76|37.62|Europe/Moscow',
  'cai|Cairo|Egypt|30.04|31.24|Africa/Cairo;los|Lagos|Nigeria|6.52|3.38|Africa/Lagos;nbo|Nairobi|Kenya|-1.29|36.82|Africa/Nairobi',
  'cpt|Cape Town|South Africa|-33.92|18.42|Africa/Johannesburg;dxb|Dubai|United Arab Emirates|25.2|55.27|Asia/Dubai',
  'bom|Mumbai|India|19.08|72.88|Asia/Kolkata;del|Delhi|India|28.61|77.21|Asia/Kolkata;bkk|Bangkok|Thailand|13.76|100.5|Asia/Bangkok',
  'sin|Singapore|Singapore|1.35|103.82|Asia/Singapore;hkg|Hong Kong|China|22.32|114.17|Asia/Hong_Kong;sha|Shanghai|China|31.23|121.47|Asia/Shanghai',
  'sel|Seoul|South Korea|37.57|126.98|Asia/Seoul;tyo|Tokyo|Japan|35.68|139.69|Asia/Tokyo;per|Perth|Australia|-31.95|115.86|Australia/Perth',
  'syd|Sydney|Australia|-33.87|151.21|Australia/Sydney;mel|Melbourne|Australia|-37.81|144.96|Australia/Melbourne',
  'akl|Auckland|New Zealand|-36.85|174.76|Pacific/Auckland'
].join(';').split(';').map((r) => { const [id, name, country, lat, lng, tz] = r.split('|'); return { id, name, country, lat: +lat, lng: +lng, tz } })

// Visible-side features [lon, lat, radius°, depth] (selenographic; +lon = east = right with north up).
const MARIA = [
  [-57, 18, 16, 0.9], [-50, 0, 13, 0.85], [-63, 32, 10, 0.8], [-45, -6, 9, 0.8], [-16, 33, 15, 1],
  [17.5, 28, 9, 1], [31, 8.5, 10, 0.95], [24, 3, 6, 0.9], [59, 17, 6.5, 1], [51, -7.8, 8, 0.85],
  [35, -15, 4.5, 0.85], [-17, -21, 9, 0.85], [-23, -10, 5, 0.8], [-39, -24, 4.5, 0.9],
  [-30, 55, 5, 0.75], [-10, 57, 5, 0.75], [10, 57, 5, 0.72], [30, 56, 4.5, 0.65], [4, 13, 4, 0.8],
  [-31, 7, 5, 0.7], [86, -1.3, 4, 0.6], [86, 13, 4, 0.6], [3, 2, 3, 0.6]
]
// [label, lon, lat, label dx, label dy] (px, from the dot)
const SEAS = [
  ['Sea of Tranquility', 31, 8.5, 0, 11], ['Sea of Serenity', 17.5, 28, 16, -11], ['Sea of Crises', 59, 17, -4, -11],
  ['Sea of Rains', -16, 33, -14, -11], ['Ocean of Storms', -57, 18, 4, 11], ['Sea of Clouds', -17, -21, 0, 11],
  ['Sea of Fertility', 51, -7.8, -6, 11], ['Tycho', -11.4, -43.3, 0, 11]
]
const PHASE_NAMES = ['New Moon', 'First Quarter', 'Full Moon', 'Last Quarter']
const MOON_NAMES = ['Wolf Moon', 'Snow Moon', 'Worm Moon', 'Pink Moon', 'Flower Moon', 'Strawberry Moon', 'Buck Moon', 'Sturgeon Moon', 'Corn Moon', "Hunter's Moon", 'Beaver Moon', 'Cold Moon']
const PERIGEE_MIN = 356400, APOGEE_MAX = 406700, MEAN_DIST = 384400
const SUPER_KM = 362500, MICRO_KM = 405000
const phaseName = (e) => e < 7 || e >= 353 ? 'New Moon' : e < 83 ? 'Waxing Crescent' : e < 97 ? 'First Quarter' : e < 173 ? 'Waxing Gibbous' : e < 187 ? 'Full Moon' : e < 263 ? 'Waning Gibbous' : e < 277 ? 'Last Quarter' : 'Waning Crescent'

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('mn')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })
  const timers = new Set()
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn() }, ms); timers.add(id); return id }
  const cancel = (id) => { clearTimeout(id); timers.delete(id) }
  cleanups.push(() => { timers.forEach(clearTimeout); timers.clear() })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const nf = new Intl.NumberFormat('en-US')
  const NB = ' '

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
    const ink = '#1a2152'
    const bg = dark ? mix(bg0, '#0b1030', 0.35) : mix(bg0, '#d8d3c4', 0.22)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#c9d0ff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg, '#c9d0ff', 0.11) : mix('#ffffff', '#d8d3c4', 0.32),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.46),
      '--hair': dark ? mix(bg, '#c9d0ff', 0.14) : mix('#ffffff', tx, 0.09),
      '--ac': dark ? '#efcd7f' : '#9a6a12',
      '--ac-soft': dark ? 'rgba(239,205,127,.14)' : 'rgba(176,124,26,.11)',
      '--ink': dark ? '#262e6e' : ink,
      '--ink-tx': '#f4dc9c',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(26,33,82,.05), 0 8px 24px rgba(26,33,82,.08)',
      '--border': dark ? `1px solid ${mix(bg, '#c9d0ff', 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(12,16,44,.36)',
      '--sky0': dark ? '#141a44' : '#28316f',
      '--sky1': dark ? '#0a0d26' : '#141a42',
      '--sky2': dark ? '#05060f' : '#0b0f2a',
      '--hero-edge': dark ? 'inset 0 0 0 1px rgba(201,208,255,.12)' : 'inset 0 0 0 1px rgba(255,255,255,.04)',
      '--gl-d': dark ? '#2a3163' : '#cfd2e6',
      '--gl-l': dark ? '#f1e8cf' : '#f3e7c4',
      '--gl-o': dark ? 'rgba(241,232,207,.18)' : 'rgba(26,33,82,.16)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── place & time zone ─────────────────────────
  const deviceTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { return '' } })()
  const byId = (id) => CITIES.find((c) => c.id === id)
  let city = byId(ctx.state?.city) || CITIES.find((c) => c.tz === deviceTz) || CITIES[0]
  let view = ['auto', 'N', 'S'].includes(ctx.state?.view) ? ctx.state.view : 'auto'
  const south = () => (view === 'auto' ? city.lat < 0 : view === 'S')
  let F = {}
  const partsF = new Map()
  function makeFormats() {
    const tz = city.tz
    const mk = (o) => { try { return new Intl.DateTimeFormat('en-US', { ...o, timeZone: tz }) } catch { return new Intl.DateTimeFormat('en-US', o) } }
    F = {
      time: mk({ hour: 'numeric', minute: '2-digit' }),
      day: mk({ weekday: 'short', month: 'short', day: 'numeric' }),
      dayLong: mk({ weekday: 'long', month: 'long', day: 'numeric' }),
      dayYear: mk({ weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
      dayYearS: mk({ month: 'short', day: 'numeric', year: 'numeric' }),
      month: mk({ month: 'long', year: 'numeric' }),
      wd: mk({ weekday: 'narrow' })
    }
  }
  function parts(ms, tz = city.tz) {
    let f = partsF.get(tz)
    if (!f) {
      try { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }) } catch { f = new Intl.DateTimeFormat('en-US', { hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }) }
      partsF.set(tz, f)
    }
    const o = {}
    for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') o[p.type] = +p.value
    if (o.hour === 24) o.hour = 0
    return o
  }
  const offsetMs = (ms) => { const p = parts(ms); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000 }
  // Local calendar day number (days since 1970-01-01 in the city's zone) and its midnight.
  const dayNum = (ms) => Math.floor((ms + offsetMs(ms)) / DAY)
  const midnightOf = (n) => { const g = n * DAY; let t = g - offsetMs(g); t = g - offsetMs(t); return t }
  const ymdUTC = (ms) => new Date(ms).toISOString().slice(0, 10)

  // ───────────────────────── derived astronomy ─────────────────────────
  const h0For = (dist) => 0.7275 * (Math.asin(6378.14 / dist) / RAD) - 0.5667
  // Altitude curve of a local day (10-min samples), with rise / set / high point.
  function dayCurve(n) {
    const t0 = midnightOf(n), t1 = midnightOf(n + 1)
    const steps = Math.max(24, Math.round((t1 - t0) / 600000))
    const pts = []
    for (let i = 0; i <= steps; i++) {
      const t = t0 + ((t1 - t0) * i) / steps
      const a = moonAltAz(t, city.lat, city.lng)
      pts.push({ t, alt: a.alt, az: a.az, h: a.alt - h0For(a.dist) })
    }
    let rise = null, set = null, top = pts[0]
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i]
      if (b.alt > top.alt) top = b
      if ((a.h < 0) !== (b.h < 0)) {
        const t = a.t + ((b.t - a.t) * a.h) / (a.h - b.h)
        if (a.h < 0 && rise == null) rise = { t, az: b.az }
        else if (a.h >= 0 && set == null) set = { t, az: a.az }
      }
    }
    return { t0, t1, pts, rise, set, top, always: pts.every((p) => p.h >= 0), never: pts.every((p) => p.h < 0) }
  }
  function nextEvent(from, kind) {
    for (let n = dayNum(from), i = 0; i < 3; i++, n++) {
      const c = dayCurve(n), e = c[kind]
      if (e && e.t > from) return e
    }
    return null
  }
  // Closest approach / farthest point in the next ~30 days (6-hour scan, then refined).
  function apsides(from) {
    const out = { peri: null, apo: null }
    const d = (t) => moonEcl(t).dist
    let a = d(from - 6 * 3600e3), b = d(from)
    for (let i = 1; i <= 124 && (!out.peri || !out.apo); i++) {
      const t = from + i * 6 * 3600e3, c = d(t)
      const key = b < a && b < c ? 'peri' : b > a && b > c ? 'apo' : null
      if (key && !out[key]) {
        let lo = t - 12 * 3600e3, hi = t
        for (let j = 0; j < 30; j++) {
          const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3
          if ((d(m1) < d(m2)) === (key === 'peri')) hi = m2; else lo = m1
        }
        const tt = (lo + hi) / 2
        if (tt >= from) out[key] = { t: tt, dist: d(tt) }
      }
      a = b; b = c
    }
    return out
  }
  const SEPT_EQX = (y) => Date.UTC(y, 8, 22, 18)
  // Named full moons from `from`, with supermoon / micromoon / blue-moon flags.
  function fullMoons(from, count) {
    const list = phasesFrom(from - 40 * DAY, count * 4 + 12).filter((p) => p.q === 0.5)
    const out = []
    let prev = null
    for (const p of list) {
      const pt = parts(p.t)
      const y = new Date(p.t).getUTCFullYear()
      const harvest = Math.abs(p.t - SEPT_EQX(y)) <= (SYNODIC / 2) * DAY
      const name = harvest ? 'Harvest Moon' : prev?.harvest ? "Hunter's Moon" : MOON_NAMES[pt.month - 1]
      const dist = moonEcl(p.t).dist
      const blue = !!prev && prev.y === pt.year && prev.m === pt.month
      const cur = { t: p.t, name, dist, harvest, blue, y: pt.year, m: pt.month, super: dist < SUPER_KM, micro: dist > MICRO_KM, key: ymdUTC(p.t) }
      if (p.t >= from) out.push(cur)
      prev = cur
      if (out.length >= count) break
    }
    return out
  }

  // ───────────────────────── formatting ─────────────────────────
  function rel(ms, base = now) {
    const d = ms - base, a = Math.abs(d)
    const fut = d >= 0
    let s
    if (a < 60e3) return fut ? 'now' : 'just now'
    if (a < 3600e3) s = `${Math.round(a / 60e3)}${NB}min`
    else if (a < 48 * 3600e3) { const h = Math.floor(a / 3600e3); s = h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}${NB}h ${Math.floor((a % 3600e3) / 60e3)}${NB}min` }
    else { const dd = Math.round(a / DAY); s = `${dd}${NB}days` }
    return fut ? `in ${s}` : `${s} ago`
  }
  const tm = (ms) => F.time.format(new Date(ms)).replace(' ', NB)
  const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
  const compass = (az) => COMPASS[Math.round(n360(az) / 22.5) % 16]

  // Little phase glyph: dark disk + lit path whose terminator is an ellipse.
  function glyph(elong, cls = '', gold = false) {
    const r = 10
    const e = n360(elong)
    const wax = e < 180
    const ee = wax ? e : 360 - e
    const rx = Math.abs(Math.cos(ee * RAD)) * r
    const flip = wax === south()
    const lit = ee < 3 ? '' : ee > 177 ? `<circle r="${r}" class="gl-l"/>` :
      `<path class="gl-l" d="M0 ${-r}A${r} ${r} 0 0 1 0 ${r}A${rx.toFixed(2)} ${r} 0 0 ${ee < 90 ? 0 : 1} 0 ${-r}Z"${flip ? ' transform="scale(-1 1)"' : ''}/>`
    return `<svg class="gl ${cls}${gold ? ' gold' : ''}" viewBox="-11 -11 22 22" aria-hidden="true"><circle r="${r}" class="gl-d"/>${lit}<circle r="${r}" class="gl-o"/></svg>`
  }
  const ICON = {
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    chev: '<path d="M7 10l5 5 5-5"/>',
    left: '<path d="M15 6l-6 6 6 6"/>',
    right: '<path d="M9 6l6 6-6 6"/>',
    star: '<path d="M12 3.6l2.55 5.2 5.7.82-4.13 4.03.98 5.69L12 16.66l-5.1 2.68.98-5.69L3.75 9.62l5.7-.82z"/>',
    rise: '<path d="M4 18h16M8 14a4 4 0 0 1 8 0"/><path d="M12 9V3M9.5 5.5L12 3l2.5 2.5"/>',
    set: '<path d="M4 18h16M8 14a4 4 0 0 1 8 0"/><path d="M12 3v6M9.5 6.5L12 9l2.5-2.5"/>',
    peak: '<path d="M4 19c3-8 13-8 16 0"/><circle cx="12" cy="7.5" r="2.2"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>'
  }
  const ic = (k, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`

  // ───────────────────────── DOM ─────────────────────────
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Rounded", "SF Pro Display", Inter, system-ui, sans-serif'
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'mn-root'
  root.appendChild(app)
  // the outer boxes are overflow:hidden but focus / scrollIntoView can still shift them: keep them at 0
  for (const el of [root, app]) { const f = () => { if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0 } }; el.addEventListener('scroll', f); cleanups.push(() => el.removeEventListener('scroll', f)) }
  app.innerHTML = `<style>
#root.mn{overflow:hidden!important;padding-bottom:0!important;touch-action:auto!important}
#root #mn-root{position:relative;height:100%;min-height:0;width:100%;display:flex;flex-direction:column;overflow:hidden!important;font-family:${FONT};color:var(--tx);background:var(--bg);font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased;letter-spacing:-.01em;font-size:15px;line-height:1.35}
#root #mn-root *{max-width:none!important}#root #mn-root canvas,#root #mn-root svg{max-height:none!important}
#mn-root button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;overflow-wrap:normal;min-width:0;-webkit-user-select:none;user-select:none}#mn-root .press{transition:transform .14s ease}
#mn-root .press:active{transform:scale(.96)}#mn-root .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#mn-root .ic{width:20px;height:20px;flex:none}#mn-root .hd{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:2px 2px 12px}
#mn-root .hd h1{margin:0;font-size:28px;font-weight:800;letter-spacing:-.03em;line-height:1.05}#mn-root .hd .sub{font-size:13px;color:var(--mu);margin-top:3px;white-space:nowrap}
#mn-root .city{display:inline-flex;align-items:center;gap:6px;height:40px;min-height:40px;padding:0 12px 0 10px;border-radius:999px;background:var(--sf);box-shadow:var(--shadow);border:var(--border);font-size:14px;font-weight:600;white-space:nowrap}
#mn-root .city .ic{width:17px;height:17px;color:var(--ac)}#mn-root .city .ic:last-child{width:15px;height:15px;color:var(--mu)}
/* hero */
#mn-root .hero{position:relative;border-radius:28px;overflow:hidden;padding:14px 16px 16px;color:#eef0ff;background:radial-gradient(130% 75% at 50% 0%,var(--sky0) 0%,var(--sky1) 52%,var(--sky2) 100%);box-shadow:var(--hero-edge),0 18px 40px -18px rgba(10,14,50,.55);isolation:isolate}
#mn-root .stars{position:absolute;inset:0;z-index:-1;pointer-events:none}#mn-root .stars i{position:absolute;border-radius:50%;background:#fff}#mn-root .stars i.tw{animation:mn-tw 3.6s ease-in-out infinite}
#mn-root.paused .stars i.tw{animation-play-state:paused}
@keyframes mn-tw{0%,100%{opacity:.15}50%{opacity:.9}}
#mn-root .dial{position:relative;margin:0 auto;touch-action:none;-webkit-user-select:none;user-select:none}
#mn-root .dial .glow{position:absolute;border-radius:50%;pointer-events:none;background:radial-gradient(circle,rgba(255,244,214,.38) 0%,rgba(255,236,190,.12) 42%,rgba(255,236,190,0) 70%);transition:opacity .4s}
#mn-root .dial canvas.moon{position:absolute;display:block;border-radius:50%}#mn-root .dial svg.ring{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
#mn-root .ring .trk{fill:none;stroke:rgba(225,230,255,.16);stroke-width:2}#mn-root .ring .arc{fill:none;stroke:url(#mn-arc);stroke-width:3;stroke-linecap:round}
#mn-root .ring .tick{stroke:rgba(225,230,255,.3);stroke-width:1.4;stroke-linecap:round}#mn-root .ring .knob{fill:#f8e7b5;stroke:#141a42;stroke-width:3;filter:drop-shadow(0 0 6px rgba(255,230,160,.8))}
#mn-root .ring .knob-hit{fill:transparent}#mn-root .dial.drag .ring .knob{fill:#fff3cf}#mn-root .dial .cg{position:absolute;width:20px;height:20px;margin:-10px 0 0 -10px;opacity:.85}
#mn-root .seas{position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity .35s}#mn-root .seas.on{opacity:1}
#mn-root .seas span{position:absolute;transform:translate(-50%,-50%);font-size:9.5px;font-weight:700;letter-spacing:.01em;color:#fff;white-space:nowrap;text-shadow:0 0 3px rgba(0,0,20,.95),0 1px 2px rgba(0,0,20,.9);padding:0 2px}
#mn-root .seas i{position:absolute;width:4px;height:4px;margin:-2px 0 0 -2px;border-radius:50%;background:#ffd88a;box-shadow:0 0 0 1.5px rgba(10,12,40,.6)}#mn-root .ph{text-align:center;margin-top:6px}
#mn-root .ph-name{font-size:30px;font-weight:800;letter-spacing:-.035em;line-height:1.08;transition:transform .25s}#mn-root .ph-name.bump{transform:scale(1.05)}#mn-root .ph-sub{margin-top:5px;font-size:14.5px;color:rgba(232,235,255,.7)}
#mn-root .ph-sub b{color:#f6dfa0;font-weight:800;font-size:16px}#mn-root .tbar{display:flex;align-items:center;justify-content:center;gap:6px;margin-top:12px}
#mn-root .tbar .step{flex:none;width:40px;height:40px;min-height:40px;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.09);color:#e9ecff}
#mn-root .tbar .when{min-width:0;flex:0 1 auto;display:inline-flex;align-items:center;gap:7px;height:40px;min-height:40px;padding:0 14px;border-radius:999px;background:rgba(255,255,255,.09);font-size:13.5px;font-weight:600;white-space:nowrap;color:#e9ecff}
#mn-root .tbar .when i{flex:none;width:7px;height:7px;border-radius:50%;background:#5eead4;box-shadow:0 0 0 3px rgba(94,234,212,.2)}#mn-root .tbar .when.away i{background:#f6dfa0;box-shadow:0 0 0 3px rgba(246,223,160,.2)}
#mn-root .tbar .when.tight{padding:0 10px}#mn-root .tbar .when.tight i{display:none}#mn-root .tbar .when span{overflow:hidden;text-overflow:ellipsis}#mn-root .tbar .now{position:absolute;top:12px;right:12px;z-index:3;height:40px;min-height:40px;padding:0 16px;border-radius:999px;box-shadow:0 6px 18px -6px rgba(244,220,156,.6);animation:mn-in .3s ease both;background:#f4dc9c;color:#151a44;font-size:13.5px;font-weight:800;white-space:nowrap}#mn-root .tbar .now[hidden]{display:none}
#mn-root .next{display:flex;justify-content:center;gap:8px;margin-top:12px;flex-wrap:wrap}#mn-root .next span{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:rgba(232,235,255,.66);white-space:nowrap}
#mn-root .next span b{color:#eef0ff;font-weight:700}#mn-root .next .gl{width:15px;height:15px}#mn-root .hint{margin-top:10px;text-align:center;font-size:11.5px;color:rgba(232,235,255,.42)}
/* glyph */
#mn-root .gl{display:block;width:22px;height:22px;overflow:visible}#mn-root .gl-d{fill:#2a3062}#mn-root .gl-l{fill:#f1ead6}#mn-root .gl-o{fill:none;stroke:rgba(241,232,207,.22);stroke-width:1}
#mn-root .card .gl-l,#mn-root .strip .gl-l{fill:var(--gl-l)}#mn-root .card .gl-o,#mn-root .strip .gl-o{stroke:var(--gl-o)}#mn-root .gl.gold .gl-l{fill:#f5cf70}
#mn-root .card .gl-d,#mn-root .strip .gl-d,#mn-root .sheet .gl-d{fill:var(--gl-d)}
/* strip */
#mn-root .strip{margin:12px -16px 0;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;touch-action:pan-x pan-y;scroll-padding:0 16px}#mn-root .strip::-webkit-scrollbar{display:none}
#mn-root .strip .trk2{display:flex;gap:6px;padding:2px 16px 4px;width:max-content}
#mn-root .strip .dc{flex:none;width:52px;min-height:0;height:86px;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:12px;white-space:nowrap}
#mn-root .strip .dc .w{font-size:11px;font-weight:700;color:var(--mu);text-transform:uppercase;letter-spacing:.04em}#mn-root .strip .dc .n{font-size:15px;font-weight:800}#mn-root .strip .dc .p{font-size:10.5px;color:var(--mu)}
#mn-root .strip .dc.today .w{color:var(--ac)}#mn-root .strip .dc.sel{background:var(--ink);color:#f3f4ff;border-color:transparent}#mn-root .strip .dc.sel .w,#mn-root .strip .dc.sel .p{color:rgba(240,240,255,.7)}
#mn-root .strip .dc.sel .gl-d{fill:#0f1438}#mn-root .strip .dc.ev{position:relative}#mn-root .strip .dc.ev::after{content:'';position:absolute;top:7px;right:8px;width:5px;height:5px;border-radius:50%;background:var(--ac)}
/* cards */
#mn-root .card{margin-top:14px;padding:16px;border-radius:24px;background:var(--sf);box-shadow:var(--shadow);border:var(--border)}#mn-root .card h2{margin:0;font-size:17px;font-weight:800;letter-spacing:-.02em}
#mn-root .card .ch{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:12px}#mn-root .card .ch small{font-size:12.5px;color:var(--mu);white-space:nowrap}
#mn-root .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}#mn-root .stat{padding:10px 10px 9px;border-radius:16px;background:var(--sf2);min-width:0}
#mn-root .stat .k{display:flex;align-items:center;gap:5px;font-size:11.5px;font-weight:700;color:var(--mu);white-space:nowrap}#mn-root .stat .k .ic{width:15px;height:15px;color:var(--ac)}
#mn-root .stat .v{margin-top:4px;font-size:17px;font-weight:800;white-space:nowrap;letter-spacing:-.02em}#mn-root .stat .s{font-size:11.5px;color:var(--mu);white-space:nowrap;margin-top:1px}
#mn-root .sky{display:block;width:100%;height:auto;margin-top:12px}#mn-root .sky .hz{stroke:var(--hair);stroke-width:1.2}#mn-root .sky .gridl{stroke:var(--hair);stroke-width:1;stroke-dasharray:2 4}
#mn-root .sky .lbl{fill:var(--mu);font-size:10px;font-weight:600}#mn-root .sky .cv{fill:none;stroke:var(--ac);stroke-width:2.4;stroke-linejoin:round}
#mn-root .sky .cvb{fill:none;stroke:var(--mu);stroke-width:1.6;stroke-dasharray:3 4;opacity:.55}#mn-root .sky .dot{fill:var(--ac);stroke:var(--sf);stroke-width:3}
#mn-root .status{display:flex;align-items:center;gap:10px;margin-top:10px;font-size:14px}
#mn-root .status .badge{flex:none;height:26px;padding:0 10px;border-radius:999px;display:inline-flex;align-items:center;font-size:12px;font-weight:800;white-space:nowrap;background:var(--ac-soft);color:var(--ac)}
#mn-root .status .badge.down{background:var(--sf2);color:var(--mu)}#mn-root .status span:last-child{color:var(--mu);min-width:0}#mn-root .tiles{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}
#mn-root .tiles .card{margin-top:0;padding:14px;border-radius:22px;min-width:0}#mn-root .tile .k{font-size:12px;font-weight:700;color:var(--mu)}
#mn-root .tile .v{font-size:20px;font-weight:800;letter-spacing:-.03em;margin-top:4px;white-space:nowrap}#mn-root .tile .s{font-size:12px;color:var(--mu);margin-top:3px}
#mn-root .bar{position:relative;height:6px;border-radius:3px;margin:12px 0 6px;background:linear-gradient(90deg,var(--ac) 0%,var(--sf2) 100%)}
#mn-root .bar i{position:absolute;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:var(--sf);border:3px solid var(--tx);transition:left .3s}
#mn-root .bar-l{display:flex;justify-content:space-between;font-size:10.5px;color:var(--mu);white-space:nowrap}
#mn-root .cyc-bar{background:linear-gradient(90deg,var(--gl-d) 0%,var(--gl-l) 50%,var(--gl-d) 100%);box-shadow:inset 0 0 0 1px var(--gl-o)}#mn-root .cyc-l{align-items:center}#mn-root .cyc-l .gl{width:13px;height:13px}
/* rows */
#mn-root .rows{display:flex;flex-direction:column}#mn-root .row{display:flex;align-items:center;gap:12px;min-height:56px;padding:8px 0;border-top:1px solid var(--hair);width:100%;text-align:left}#mn-root .rows>.row:first-child{border-top:0}
#mn-root .row .gl,#mn-root .fm .gl{width:30px;height:30px;flex:none}#mn-root .row .tx{flex:1;min-width:0}#mn-root .tx .t1{font-size:15px;font-weight:700;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
#mn-root .tx .t2{font-size:12.5px;color:var(--mu);margin-top:2px}#mn-root .row .rt{font-size:13px;font-weight:700;color:var(--mu);white-space:nowrap;text-align:right}#mn-root .row.first .rt{color:var(--ac)}
#mn-root .tag{display:inline-flex;align-items:center;height:19px;padding:0 7px;border-radius:999px;font-size:10.5px;font-weight:800;letter-spacing:.02em;white-space:nowrap;background:var(--sf2);color:var(--mu)}
#mn-root .tag.super{background:linear-gradient(90deg,#f5c25c,#f39a4a);color:#3a1d00}#mn-root .tag.blue{background:#3b82f6;color:#fff}#mn-root .tag.harv{background:var(--ac-soft);color:var(--ac)}
#mn-root .fm{display:flex;align-items:center;gap:12px;min-height:58px;border-top:1px solid var(--hair)}#mn-root .rows>.fm:first-child{border-top:0}
#mn-root .fm .go{flex:1;min-width:0;display:flex;align-items:center;gap:12px;min-height:56px;text-align:left}
#mn-root .fm .starb{width:44px;height:44px;min-height:44px;border-radius:50%;display:grid;place-items:center;color:var(--mu);flex:none}#mn-root .fm .starb.on{color:#f2b53c}#mn-root .fm .starb.on .ic{fill:currentColor}
#mn-root .fm .starb.pop{animation:mn-pop .45s cubic-bezier(.3,1.6,.5,1)}
@keyframes mn-pop{0%{transform:scale(.6)}60%{transform:scale(1.25)}100%{transform:scale(1)}}
#mn-root .saved{margin-bottom:12px}#mn-root .more{width:100%;height:44px;min-height:44px;margin-top:6px;border-radius:14px;background:var(--sf2);font-size:14px;font-weight:700;color:var(--ac)}
#mn-root .saved .lbl{font-size:12px;font-weight:800;color:var(--mu);text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px}#mn-root .chips{display:flex;gap:8px;overflow-x:auto;scrollbar-width:none;margin:0 -16px;padding:0 16px 2px}
#mn-root .chips::-webkit-scrollbar{display:none}
#mn-root .sv{flex:none;display:flex;align-items:center;gap:10px;min-height:0;height:58px;padding:0 14px 0 10px;border-radius:18px;background:var(--ink);color:#f3f4ff;text-align:left;white-space:nowrap}
#mn-root .sv .gl{width:30px;height:30px}#mn-root .sv .gl-d{fill:#0f1438}#mn-root .sv b{display:block;font-size:14px}#mn-root .sv small{display:block;font-size:12px;color:#f4dc9c;font-weight:700}
#mn-root .empty{display:flex;align-items:center;gap:12px;padding:12px;border-radius:18px;background:var(--sf2);font-size:13.5px;color:var(--mu)}#mn-root .empty .tx{flex:1;min-width:0}
#mn-root .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:44px;min-height:44px;padding:0 16px;border-radius:14px;background:var(--ink);color:var(--ink-tx);font-size:14px;font-weight:800;white-space:nowrap}
#mn-root .btn.sm{height:38px;min-height:38px;padding:0 12px;font-size:13px;border-radius:12px}
#mn-root .err{padding:12px;border-radius:16px;background:var(--sf2);font-size:13.5px;color:var(--mu);display:flex;align-items:center;gap:10px;justify-content:space-between}
#mn-root .sk{height:58px;border-radius:18px;background:linear-gradient(90deg,var(--sf2) 0%,var(--hair) 50%,var(--sf2) 100%);background-size:200% 100%;animation:mn-sh 1.2s linear infinite}
@keyframes mn-sh{to{background-position:-200% 0}}
/* calendar */
#mn-root .cal .nav{display:flex;gap:6px}#mn-root .cal .nav button{width:38px;height:38px;min-height:38px;border-radius:12px;background:var(--sf2);display:grid;place-items:center}#mn-root .cal .nav .ic{width:18px;height:18px}
#mn-root .cg7{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}#mn-root .cg7 .wd{text-align:center;font-size:11px;font-weight:700;color:var(--mu);padding-bottom:4px}
#mn-root .cg7 .cd{position:relative;min-height:0;height:62px;border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding-top:6px;gap:3px;font-size:12px;font-weight:700;white-space:nowrap;min-width:0}
#mn-root .cg7 .cd .gl{width:22px;height:22px}#mn-root .cg7 .cd.out{opacity:.32}#mn-root .cg7 .cd.today{box-shadow:inset 0 0 0 1.5px var(--ac)}#mn-root .cg7 .cd.sel{background:var(--ink);color:#f3f4ff}
#mn-root .cg7 .cd.sel .gl-d{fill:#0f1438}#mn-root .cg7 .cd .ev{font-size:8.5px;line-height:1;font-weight:800;letter-spacing:.03em;text-transform:uppercase;color:var(--ac)}#mn-root .cg7 .cd.sel .ev{color:#f4dc9c}
#mn-root .foot{margin:18px 4px 4px;font-size:11.5px;color:var(--mu);text-align:center;line-height:1.5}
/* sheet */
#mn-root .layer{position:absolute;inset:0;z-index:20;display:none}#mn-root .layer.show{display:block}#mn-root .layer .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#mn-root .layer.open .scrim{opacity:1}
#root #mn-root .sheet{position:absolute;left:0;right:0;bottom:0;max-height:86%;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding-bottom:max(12px,env(safe-area-inset-bottom));max-width:none!important;width:100%}
#root #mn-root .layer.open .sheet{transform:translateY(0)}#root #mn-root .sheet.drag{transition:none}#mn-root .grab{height:26px;display:grid;place-items:center;flex:none;touch-action:none}
#mn-root .grab::before{content:'';width:40px;height:5px;border-radius:3px;background:var(--hair)}#mn-root .sbody{overflow-y:auto;overscroll-behavior:contain;padding:0 16px 8px;min-height:0}
#mn-root .sbody h3{margin:0 0 12px;font-size:20px;font-weight:800;letter-spacing:-.02em}#mn-root .srch{display:flex;align-items:center;gap:8px;height:46px;padding:0 12px;border-radius:14px;background:var(--sf2);color:var(--mu)}
#root #mn-root .srch input{flex:1;min-width:0;border:0;outline:0;background:none;color:var(--tx);font-size:16px;min-height:0;height:44px;padding:0}
#mn-root .seg{display:flex;padding:3px;border-radius:13px;background:var(--sf2);margin:12px 0 4px}#mn-root .seg button{flex:1;height:36px;min-height:36px;border-radius:10px;font-size:13px;font-weight:700;color:var(--mu);white-space:nowrap}
#mn-root .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}#mn-root .seg-l{font-size:12px;color:var(--mu);margin-top:14px}
#mn-root .cl{display:flex;align-items:center;gap:12px;width:100%;min-height:54px;padding:6px 2px;border-top:1px solid var(--hair);text-align:left}#mn-root .cl .tx{flex:1;min-width:0}
#mn-root .cl b{display:block;font-size:15px;font-weight:700}#mn-root .cl small{display:block;font-size:12.5px;color:var(--mu)}#mn-root .cl .tm{font-size:13px;color:var(--mu);white-space:nowrap}#mn-root .cl .ic{color:var(--ac)}
#mn-root .cl.on b{color:var(--ac)}
#mn-root .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;justify-content:space-between;padding:10px 10px 10px 16px;border-radius:16px;background:#141836;color:#f1f2ff;font-size:14px;box-shadow:0 10px 30px rgba(0,0,0,.3);transform:translateY(140%);opacity:0;transition:transform .3s,opacity .3s;pointer-events:none}
#mn-root .toast.on{transform:none;opacity:1;pointer-events:auto}
#mn-root .toast button{height:36px;min-height:36px;padding:0 12px;border-radius:10px;background:rgba(255,255,255,.12);font-weight:800;font-size:13px;color:#f4dc9c;white-space:nowrap}
#mn-root .stg{animation:mn-in .45s cubic-bezier(.2,.8,.3,1) both}
@keyframes mn-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
/* compact card */
#mn-root.compact .scroll{overflow:hidden;padding:10px}#mn-root.compact .hd,#mn-root.compact .strip,#mn-root.compact .card,#mn-root.compact .tiles,#mn-root.compact .foot,#mn-root.compact .hint,#mn-root.compact .tbar{display:none}
#mn-root.compact .hero{height:100%;display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:24px}#mn-root.compact .dial{margin:0;flex:none}#mn-root.compact .ph{text-align:left;margin:0;flex:1;min-width:0}
#mn-root.compact .ph-name{font-size:23px}#mn-root.compact .ph-sub{font-size:13px}#mn-root.compact .cplace{display:block}
#mn-root .cplace{display:none;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:rgba(232,235,255,.5);margin-bottom:6px}
#mn-root.compact .next{justify-content:flex-start;flex-direction:column;gap:5px;margin-top:10px}
@media (prefers-reduced-motion: reduce){#mn-root *{animation:none!important;transition:none!important}}
</style>
<div class="scroll">
  <header class="hd">
    <div><h1>Moon</h1><div class="sub" data-r="date"></div></div>
    <button class="city press" data-act="city" aria-label="Change place">${ic('pin')}<span data-r="city"></span>${ic('chev')}</button>
  </header>
  <section class="hero" aria-label="Moon phase">
    <div class="stars" aria-hidden="true"></div>
    <div class="dial" role="slider" aria-label="Lunar cycle — drag around the ring to travel in time" tabindex="0">
      <div class="glow"></div>
      <canvas class="moon"></canvas>
      <div class="seas" aria-hidden="true"></div>
      <svg class="ring" aria-hidden="true"></svg>
    </div>
    <div class="ph">
      <div class="cplace" data-r="cplace"></div>
      <div class="ph-name" data-r="name">&nbsp;</div>
      <div class="ph-sub"><b data-r="illum">–</b> illuminated · <span data-r="age"></span></div>
      <div class="tbar">
        <button class="step press" data-act="prev" aria-label="One day earlier">${ic('left')}</button>
        <div class="when" data-r="when"><i></i><span></span></div>
        <button class="step press" data-act="next" aria-label="One day later">${ic('right')}</button>
        <button class="now press" data-act="now" hidden>Now</button>
      </div>
      <div class="next" data-r="next"></div>
    </div>
    <div class="hint">Turn the ring to travel in time · tap the Moon for its seas</div>
  </section>
  <div class="strip" data-r="strip"><div class="trk2"></div></div>
  <section class="card tonight stg" style="animation-delay:.04s">
    <div class="ch"><h2 data-r="tn-title">Tonight</h2><small data-r="tn-tz"></small></div>
    <div class="stats" data-r="tn-stats"></div>
    <svg class="sky" data-r="sky" viewBox="0 0 320 120" preserveAspectRatio="none" aria-hidden="true"></svg>
    <div class="status" data-r="tn-status"></div>
  </section>
  <div class="tiles stg" style="animation-delay:.08s">
    <section class="card tile" data-r="dist"></section>
    <section class="card tile" data-r="cycle"></section>
  </div>
  <section class="card stg" style="animation-delay:.12s">
    <div class="ch"><h2>Coming up</h2><small data-r="up-from"></small></div>
    <div class="rows" data-r="phases"></div>
  </section>
  <section class="card stg" style="animation-delay:.16s">
    <div class="ch"><h2>Full moons ahead</h2><small>names &amp; supermoons</small></div>
    <div class="saved" data-r="saved"></div>
    <div class="rows" data-r="fulls"></div>
  </section>
  <section class="card cal stg" style="animation-delay:.2s">
    <div class="ch"><h2 data-r="cal-title"></h2><div class="nav"><button class="press" data-act="cal-prev" aria-label="Previous month">${ic('left')}</button><button class="press" data-act="cal-next" aria-label="Next month">${ic('right')}</button></div></div>
    <div class="cg7" data-r="cal"></div>
  </section>
  <div class="foot" data-r="foot"></div>
</div>
<div class="layer"><div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true" aria-label="Place"><div class="grab"></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`

  const $ = (s) => app.querySelector(s)
  const R = (k) => app.querySelector(`[data-r="${k}"]`)
  const scroller = $('.scroll')
  const dial = $('.dial'), cvs = $('canvas.moon'), ring = $('svg.ring'), glow = $('.glow'), seasEl = $('.seas')
  applyVars()

  // stars never sit on text (a dot beside a word reads as punctuation): hide the ones under it
  let starT = 0
  function clearStars() {
    const boxes = []
    for (const el of app.querySelectorAll('.hero .cplace,.hero .ph-name,.hero .ph-sub,.hero .next span,.hero .hint,.hero .tbar>*')) {
      if (el.matches('.tbar>*')) { const b = el.getBoundingClientRect(); if (b.width) boxes.push(b); continue }
      const rg = document.createRange(); rg.selectNodeContents(el)
      for (const b of rg.getClientRects()) if (b.width) boxes.push(b)
    }
    for (const st of app.querySelectorAll('.stars i')) {
      const r = st.getBoundingClientRect()
      st.style.visibility = boxes.some((b) => r.right > b.left - 6 && r.left < b.right + 6 && r.bottom > b.top - 4 && r.top < b.bottom + 4) ? 'hidden' : ''
    }
  }
  const queueStars = () => { if (!starT) starT = later(() => { starT = 0; clearStars() }, 160) }
  // stars, scattered once
  {
    let s = 7
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
    let h = ''
    for (let i = 0; i < 46; i++) {
      const z = rnd() < 0.12 ? 2.2 : rnd() < 0.4 ? 1.5 : 1
      h += `<i class="${i % 4 === 0 ? 'tw' : ''}" style="left:${(rnd() * 100).toFixed(2)}%;top:${(rnd() * 100).toFixed(2)}%;width:${z}px;height:${z}px;opacity:${(0.2 + rnd() * 0.55).toFixed(2)};animation-delay:${(rnd() * 3.6).toFixed(2)}s"></i>`
    }
    $('.stars').innerHTML = h
  }

  // ───────────────────────── time model ─────────────────────────
  let now = Date.now()
  let offset = 0               // ms from now; 0 = live
  const selT = () => now + offset
  let calMonth = null          // { y, m } (1-based m) or null = follow selection

  // ───────────────────────── moon renderer ─────────────────────────
  let tex = null               // { N, idx, nx, nz, alb, a }
  let moonCss = 190
  let dpr = 1
  const g2 = cvs.getContext('2d')
  function noise3() {
    const hash = (x, y, z) => { let h = (x * 374761393 + y * 668265263 + z * 1274126177) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296 }
    const sm = (t) => t * t * (3 - 2 * t)
    return (x, y, z) => {
      const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z)
      const xf = sm(x - xi), yf = sm(y - yi), zf = sm(z - zi)
      const l = (a, b, t) => a + (b - a) * t
      const c = (dx, dy, dz) => hash(xi + dx, yi + dy, zi + dz)
      return l(l(l(c(0, 0, 0), c(1, 0, 0), xf), l(c(0, 1, 0), c(1, 1, 0), xf), yf), l(l(c(0, 0, 1), c(1, 0, 1), xf), l(c(0, 1, 1), c(1, 1, 1), xf), yf), zf)
    }
  }
  function buildTexture(N) {
    const nz3 = noise3()
    const fbm = (x, y, z) => 0.5 * nz3(x * 3, y * 3, z * 3) + 0.27 * nz3(x * 7, y * 7, z * 7) + 0.15 * nz3(x * 15, y * 15, z * 15) + 0.08 * nz3(x * 31, y * 31, z * 31)
    const idx = [], nx = [], nzA = [], alb = [], al = [], vy = [], bmp = []
    const r = N / 2
    const vec = (lon, lat) => [cosD(lat) * sinD(lon), sinD(lat), cosD(lat) * cosD(lon)]
    const maria = MARIA.map(([lo, la, rr, d]) => ({ v: vec(lo, la), c: cosD(rr + 6), rr, d }))
    for (let py = 0; py < N; py++) {
      for (let px = 0; px < N; px++) {
        const x = (px + 0.5 - r) / r, y = (r - py - 0.5) / r
        const q = x * x + y * y
        if (q > 1.0 + 2.5 / r) continue
        const z = Math.sqrt(Math.max(0, 1 - q))
        const n = fbm(x + 3.1, y + 1.7, z + 0.4)
        const w = nz3(x * 2.2 + 9, y * 2.2 + 4, z * 2.2 + 1)
        let m = 0
        for (const M of maria) {
          const dot = x * M.v[0] + y * M.v[1] + z * M.v[2]
          if (dot < M.c) continue
          const ang = Math.acos(Math.min(1, dot)) / RAD + (n - 0.5) * 9 + (w - 0.5) * 8
          const t = Math.max(0, Math.min(1, (M.rr + 3 - ang) / 8))
          const f = M.d * t * t * (3 - 2 * t)
          m = 1 - (1 - m) * (1 - f)
        }
        m = Math.min(1, m)
        const fine = nz3(x * 60, y * 60, z * 60) - 0.5
        let a = (0.84 + 0.22 * (n - 0.5) + fine * 0.05) * (1 - 0.44 * m) + m * (w - 0.5) * 0.08
        idx.push(py * N + px); nx.push(x); nzA.push(z); vy.push(y); alb.push(a); bmp.push(n + fine * 0.15)
        al.push(Math.max(0, Math.min(1, (1 - Math.sqrt(q)) * r + 0.5)))
      }
    }
    const A = Float32Array.from(alb), X = Float32Array.from(nx), Y = Float32Array.from(vy), Z = Float32Array.from(nzA), Bm = Float32Array.from(bmp)
    // craters (seeded): darker floor, bright rim, faint ejecta
    let s = 20261024
    const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647)
    const craters = []
    for (let i = 0; i < 260; i++) craters.push([(rnd() * 2 - 1) * 84, Math.asin(rnd() * 2 - 1) / RAD * 0.94, 0.5 + Math.pow(rnd(), 3) * 4.2, 0])
    // bright young craters: Tycho, Copernicus, Kepler, Aristarchus, Proclus, Byrgius
    craters.push([-11.4, -43.3, 2.4, 1], [-20.1, 9.6, 2.2, 0.8], [-38, 8.1, 1.2, 0.7], [-47.4, 23.7, 1, 1.1], [46.8, 16.1, 0.9, 0.7], [-65, -24.7, 1, 0.5])
    // pixel -> sample lookup, so each feature only visits the pixels around it
    const PIX = new Int32Array(N * N).fill(-1)
    idx.forEach((q, i) => { PIX[q] = i })
    const around = (v, ang, fn) => {
      const rad = (2 * Math.sin(Math.min(180, ang) * RAD / 2)) * r + 2
      const cx = r + v[0] * r, cy = r - v[1] * r
      for (let py = Math.max(0, Math.floor(cy - rad)); py <= Math.min(N - 1, Math.ceil(cy + rad)); py++) {
        for (let px = Math.max(0, Math.floor(cx - rad)); px <= Math.min(N - 1, Math.ceil(cx + rad)); px++) {
          const i = PIX[py * N + px]
          if (i >= 0) fn(i)
        }
      }
    }
    const cr = craters.map(([lo, la, rr, k]) => ({ v: vec(lo, la), c: cosD(rr * 2.2), rr, k }))
    for (const C of cr) {
      around(C.v, C.rr * 2.2, (i) => {
        const dot = X[i] * C.v[0] + Y[i] * C.v[1] + Z[i] * C.v[2]
        if (dot < C.c) return
        const t = Math.acos(Math.min(1, dot)) / RAD / C.rr
        // soft bowl + raised rim in the bump map; bright craters also lift the albedo with a halo
        Bm[i] += t < 1 ? -0.35 * (1 - t * t) : t < 1.25 ? 0.25 * (1.25 - t) / 0.25 : 0
        if (C.k) A[i] *= 1 + C.k * 0.22 * Math.exp(-t * t * 0.5)
        else if (t < 1.1) A[i] *= 1 + 0.035 * (t > 0.85 ? 1 : -0.6)
      })
    }
    // Tycho & Copernicus ray systems
    const rays = [[vec(-11.4, -43.3), 55, 0.16, 16], [vec(-20.1, 9.6), 22, 0.1, 11], [vec(-38, 8.1), 14, 0.07, 8]]
    for (const [v, reach, k, nr] of rays) {
      const bear = Array.from({ length: nr }, () => rnd() * Math.PI * 2)
      const cMin = cosD(reach)
      around(v, reach, (i) => {
        const dot = X[i] * v[0] + Y[i] * v[1] + Z[i] * v[2]
        if (dot < cMin) return
        const ang = Math.acos(Math.min(1, dot)) / RAD
        const b = Math.atan2(X[i] - v[0], Y[i] - v[1])
        let ray = 0
        for (const bb of bear) { const d = Math.cos(b - bb); if (d > 0.992) ray = Math.max(ray, (d - 0.992) / 0.008) }
        A[i] *= 1 + k * (ray * 0.8 + 0.12) * Math.exp(-ang / (reach * 0.4)) * Math.min(1, ang / 3)
      })
    }
    return { N, idx: Int32Array.from(idx), nx: X, ny: Y, nz: Z, alb: A, bm: Bm, a: Float32Array.from(al) }
  }
  let img = null
  function drawMoon(ph) {
    if (!tex) return
    const { N, idx, nx, nz, alb, bm, a } = tex
    if (!img || img.width !== N) img = g2.createImageData(N, N)
    const D = img.data
    const e = ph.elong * RAD
    const sx = Math.sin(e), sz = -Math.cos(e)
    const sh = south(), last = N * N - 1
    const es = 0.03 + 0.15 * Math.pow(1 - ph.frac, 2.2)
    for (let i = 0; i < idx.length; i++) {
      const d0 = nx[i] * sx + nz[i] * sz
      // relief only matters near the terminator: rims catch light, bowls fall into shadow
      const d = d0 + (bm[i] - 0.5) * 0.05 * (1 - Math.min(1, Math.abs(d0) * 3))
      let lit = (d + 0.03) / 0.08
      lit = lit <= 0 ? 0 : lit >= 1 ? 1 : lit * lit * (3 - 2 * lit)
      const al = alb[i]
      const b = lit * (0.5 + 0.5 * Math.pow(d > 0 ? d : 0, 0.32)) * al
      const ee = (1 - lit) * al * es
      const j = (sh ? last - idx[i] : idx[i]) * 4
      D[j] = 22 + b * 246 + ee * 120
      D[j + 1] = 26 + b * 236 + ee * 140
      D[j + 2] = 50 + b * 212 + ee * 190
      D[j + 3] = 255 * a[i]
    }
    g2.putImageData(img, 0, 0)
  }
  function layoutDial() {
    const compact = app.classList.contains('compact')
    const avail = compact ? Math.min(root.clientHeight - 24, (root.clientWidth || 360) * 0.46) : Math.min(276, (root.clientWidth || 390) - 64)
    const S = Math.max(120, Math.floor(avail))
    dial.style.width = dial.style.height = S + 'px'
    const nextCss = Math.round(S * 0.7)
    const ndpr = Math.min(2, window.devicePixelRatio || 1)
    const pos = (S - nextCss) / 2
    cvs.style.width = cvs.style.height = nextCss + 'px'
    cvs.style.left = cvs.style.top = pos + 'px'
    glow.style.width = glow.style.height = nextCss * 1.7 + 'px'
    glow.style.left = glow.style.top = (S - nextCss * 1.7) / 2 + 'px'
    if (!tex || nextCss !== moonCss || ndpr !== dpr) {
      moonCss = nextCss; dpr = ndpr
      const N = Math.round(moonCss * dpr)
      cvs.width = cvs.height = N
      tex = buildTexture(N)
      img = null
    }
    buildRing(S)
    placeSeas()
  }
  let ringS = 0
  function buildRing(S) {
    ringS = S
    const c = S / 2, r = S / 2 - 12
    let ticks = ''
    for (let i = 0; i < 30; i++) {
      if (i % 7.5 === 0) continue
      const a = (i / 29.53) * Math.PI * 2
      const len = 3
      ticks += `<line class="tick" x1="${(c + Math.sin(a) * (r - len)).toFixed(1)}" y1="${(c - Math.cos(a) * (r - len)).toFixed(1)}" x2="${(c + Math.sin(a) * (r + len)).toFixed(1)}" y2="${(c - Math.cos(a) * (r + len)).toFixed(1)}"/>`
    }
    ring.setAttribute('viewBox', `0 0 ${S} ${S}`)
    ring.innerHTML = `<defs><linearGradient id="mn-arc" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8ea2ff" stop-opacity=".5"/><stop offset="1" stop-color="#f6dfa0"/></linearGradient></defs>
      <circle class="trk" cx="${c}" cy="${c}" r="${r}"/>${ticks}<path class="arc" d=""/><circle class="knob-hit" r="22"/><circle class="knob" r="8"/>`
    app.querySelectorAll('.dial .cg').forEach((n) => n.remove())
    for (let q = 0; q < 4; q++) {
      const a = (q / 4) * Math.PI * 2
      const el = document.createElement('div')
      el.className = 'cg'
      el.style.left = c + Math.sin(a) * (r + 0.5) + 'px'
      el.style.top = c - Math.cos(a) * (r + 0.5) + 'px'
      el.innerHTML = glyph(q * 90 + (q === 0 ? 0.5 : 0))
      dial.appendChild(el)
    }
    ring.style.zIndex = 2
  }
  function placeRing(age) {
    if (!ringS) return
    const c = ringS / 2, r = ringS / 2 - 12
    const f = Math.max(0, Math.min(0.99999, age / SYNODIC))
    const a = f * Math.PI * 2
    const x = c + Math.sin(a) * r, y = c - Math.cos(a) * r
    ring.querySelector('.arc').setAttribute('d', f < 0.004 ? '' : `M${c} ${c - r}A${r} ${r} 0 ${f > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}`)
    for (const k of ['.knob', '.knob-hit']) { const n = ring.querySelector(k); n.setAttribute('cx', x.toFixed(2)); n.setAttribute('cy', y.toFixed(2)) }
    dial.setAttribute('aria-valuetext', `Day ${age.toFixed(1)} of ${SYNODIC.toFixed(1)}`)
  }
  let seasOn = false
  function placeSeas() {
    const S = ringS, c = S / 2, R0 = moonCss / 2
    const sg = south() ? -1 : 1
    seasEl.innerHTML = SEAS.map(([n, lo, la, dx, dy]) => {
      const x = c + sg * cosD(la) * sinD(lo) * R0, y = c - sg * sinD(la) * R0
      return `<i style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px"></i><span style="left:${(x + sg * dx).toFixed(1)}px;top:${(y + sg * dy).toFixed(1)}px">${esc(n)}</span>`
    }).join('')
    seasEl.classList.toggle('on', seasOn)
  }

  // ───────────────────────── loop (tween + deferred moon paint) ─────────────────────────
  let raf = 0
  let illumShown = null, illumTarget = 0
  let moonDirty = false, curPh = null
  function loop() {
    if (moonDirty && curPh) { drawMoon(curPh); moonDirty = false }
    if (illumShown == null) illumShown = illumTarget
    const d = illumTarget - illumShown
    illumShown = Math.abs(d) < 0.05 ? illumTarget : illumShown + d * 0.22
    R('illum').textContent = `${Math.round(illumShown)}%`
    raf = (moonDirty || illumShown !== illumTarget) && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && !ctx.paused) raf = requestAnimationFrame(loop) }
  cleanups.push(() => { cancelAnimationFrame(raf); raf = 0 })

  // ───────────────────────── hero ─────────────────────────
  let lastName = ''
  function updateHero() {
    const t = selT()
    const ph = moonPhase(t)
    curPh = ph
    const name = phaseName(ph.elong)
    const nameEl = R('name')
    if (name !== lastName) {
      nameEl.textContent = name
      if (lastName && !reduced) { nameEl.classList.add('bump'); later(() => nameEl.classList.remove('bump'), 220) }
      lastName = name
    }
    const age = (t - prevNew(t)) / DAY
    illumTarget = ph.frac * 100
    if (reduced || illumShown == null) illumShown = illumTarget
    R('age').textContent = name === 'Full Moon' || name === 'New Moon' ? `day ${age.toFixed(1)} of ${SYNODIC.toFixed(1)}` : `${ph.elong < 180 ? 'waxing' : 'waning'}, day ${age.toFixed(1)}`
    glow.style.opacity = (0.15 + ph.frac * 0.85).toFixed(2)
    placeRing(age)
    const live = offset === 0
    const w = R('when')
    w.classList.toggle('away', !live)
    w.classList.toggle('tight', app.clientWidth < 350)
    w.querySelector('span').textContent = live ? `Now · ${tm(t)}` : `${(app.clientWidth < 350 ? F.dayYearS : F.dayYear).format(new Date(t)).replace(/, (\d{4})$/, (m, y) => (+y === parts(now).year ? '' : ` ’${String(y).slice(2)}`))} · ${tm(t)}`
    $('[data-act=now]').hidden = live
    const nx = phasesFrom(t - 90e3, 4)
    const nf2 = nx.find((p) => p.q === 0.5), nn = nx.find((p) => p.q === 0)
    R('next').innerHTML = [nf2 && `<span>${glyph(180)}Full <b>${rel(nf2.t, t)}</b></span>`, nn && `<span>${glyph(0.5)}New <b>${rel(nn.t, t)}</b></span>`].filter(Boolean).join('')
    R('cplace').textContent = live ? city.name : F.day.format(new Date(t))
    queueStars()
    moonDirty = true
    kick()
  }

  // ───────────────────────── strip ─────────────────────────
  const STRIP_BACK = 3, STRIP_AHEAD = 62
  let stripBase = null
  function buildStrip() {
    const n0 = dayNum(now)
    stripBase = n0
    let h = ''
    const evDays = new Map(phasesFrom(midnightOf(n0 - STRIP_BACK), 12).map((p) => [dayNum(p.t), p.t]))
    const clockOff = now - midnightOf(n0)
    for (let i = -STRIP_BACK; i <= STRIP_AHEAD; i++) {
      const n = n0 + i
      const t = midnightOf(n) + clockOff
      const ph = moonPhase(evDays.has(n) ? evDays.get(n) : t)
      const d = new Date(t)
      h += `<button class="dc press${i === 0 ? ' today' : ''}${evDays.has(n) ? ' ev' : ''}" data-day="${n}" aria-label="${esc(F.dayLong.format(d))}"><span class="w">${i === 0 ? 'Today' : esc(F.wd.format(d))}</span>${glyph(ph.elong)}<span class="n">${parts(t).day}</span><span class="p">${Math.round(ph.frac * 100)}%</span></button>`
    }
    $('.strip .trk2').innerHTML = h
    markStrip(true)
  }
  let lastStripSel = null
  function markStrip(instant) {
    const n = dayNum(selT())
    if (n === lastStripSel && !instant) return
    lastStripSel = n
    const strip = R('strip')
    strip.querySelectorAll('.dc.sel').forEach((b) => b.classList.remove('sel'))
    const b = strip.querySelector(`[data-day="${n}"]`)
    if (b) {
      b.classList.add('sel')
      const target = b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2
      try { strip.scrollTo({ left: Math.max(0, target), behavior: instant || reduced || dragging ? 'auto' : 'smooth' }) } catch { strip.scrollLeft = target }
    }
  }

  // ───────────────────────── details ─────────────────────────
  function skyPath(curve) {
    const W = 320, H = 120, top = 12, bot = 108
    const y = (alt) => top + ((90 - alt) / 180) * (bot - top)
    const span = curve.t1 - curve.t0
    let up = '', dn = ''
    curve.pts.forEach((p, i) => {
      const x = ((p.t - curve.t0) / span) * W
      const cmd = `${i ? 'L' : 'M'}${x.toFixed(1)} ${y(p.alt).toFixed(1)}`
      up += cmd
    })
    const hz = y(0)
    return { up, hz, y, W, span }
  }
  function updateTonight() {
    const t = selT()
    const n = dayNum(t)
    const c = dayCurve(n)
    const live = offset === 0
    R('tn-title').textContent = live || n === dayNum(now) ? `Today in ${city.name}` : `${F.day.format(new Date(t))} in ${city.name}`
    R('tn-tz').textContent = deviceTz === city.tz ? '' : `${tm(now)} there`
    const top = c.top
    const stat = (k, icon, v, s) => `<div class="stat"><div class="k">${ic(icon)}${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`
    R('tn-stats').innerHTML =
      stat('Moonrise', 'rise', c.rise ? tm(c.rise.t) : '—', c.rise ? `${compass(c.rise.az)} · ${Math.round(c.rise.az)}°` : c.always ? 'up all day' : 'no rise today') +
      stat('Moonset', 'set', c.set ? tm(c.set.t) : '—', c.set ? `${compass(c.set.az)} · ${Math.round(c.set.az)}°` : c.never ? 'not up today' : 'no set today') +
      stat('Highest', 'peak', top.alt > 0 ? `${Math.round(top.alt)}°` : '—', top.alt > 0 ? `${tm(top.t)} · ${compass(top.az)}` : 'below horizon')
    // chart
    const P = skyPath(c)
    const W = P.W
    const hrs = [0, 6, 12, 18].map((h) => {
      const x = (h / 24) * W
      return `<line class="gridl" x1="${x}" y1="10" x2="${x}" y2="110"/><text class="lbl" x="${x + 4}" y="118">${h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? h + 'a' : h - 12 + 'p'}</text>`
    }).join('')
    const sel = live || n === dayNum(t) ? t : null
    let dot = ''
    if (sel != null && sel >= c.t0 && sel <= c.t1) {
      const a = moonAltAz(sel, city.lat, city.lng)
      dot = `<circle class="dot" cx="${(((sel - c.t0) / P.span) * W).toFixed(1)}" cy="${P.y(a.alt).toFixed(1)}" r="6"/>`
    }
    R('sky').innerHTML = `<defs><linearGradient id="mn-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--ac)" stop-opacity=".28"/><stop offset="1" stop-color="var(--ac)" stop-opacity="0"/></linearGradient>
      <clipPath id="mn-up"><rect x="0" y="0" width="${W}" height="${P.hz.toFixed(1)}"/></clipPath><clipPath id="mn-dn"><rect x="0" y="${P.hz.toFixed(1)}" width="${W}" height="120"/></clipPath></defs>
      ${hrs}<text class="lbl" x="${W - 4}" y="${(P.hz + 13).toFixed(1)}" text-anchor="end">horizon</text>
      <path d="${P.up}L${W} ${P.hz}L0 ${P.hz}Z" fill="url(#mn-sky)" clip-path="url(#mn-up)"/>
      <path class="cvb" d="${P.up}" clip-path="url(#mn-dn)"/><path class="cv" d="${P.up}" clip-path="url(#mn-up)"/>
      <line class="hz" x1="0" y1="${P.hz.toFixed(1)}" x2="${W}" y2="${P.hz.toFixed(1)}"/>${dot}`
    // status
    const a = moonAltAz(t, city.lat, city.lng)
    const upNow = a.alt - h0For(a.dist) >= 0
    let msg
    if (upNow) {
      const s = nextEvent(t, 'set')
      msg = `<span class="badge">${live ? 'Up now' : 'Up'}</span><span>${Math.round(Math.max(0, a.alt))}° above the ${compass(a.az)} horizon${s ? ` · sets ${s.t - t < DAY && dayNum(s.t) === n ? 'at ' : ''}${dayNum(s.t) === n ? tm(s.t) : `${F.day.format(new Date(s.t))}, ${tm(s.t)}`}` : ''}</span>`
    } else {
      const r = nextEvent(t, 'rise')
      msg = `<span class="badge down">Below horizon</span><span>${r ? `rises ${dayNum(r.t) === n ? 'at ' + tm(r.t) : (dayNum(r.t) === n + 1 ? 'tomorrow ' : F.day.format(new Date(r.t)) + ', ') + tm(r.t)} in the ${compass(r.az)}` : 'no moonrise soon'}</span>`
    }
    R('tn-status').innerHTML = msg
  }
  function updateTiles() {
    const t = selT()
    const ph = curPh || moonPhase(t)
    const pct = Math.max(0, Math.min(1, (ph.dist - PERIGEE_MIN) / (APOGEE_MAX - PERIGEE_MIN)))
    const diff = (MEAN_DIST - ph.dist) / MEAN_DIST
    const ap = apsides(t)
    const nxt = ap.peri && (!ap.apo || ap.peri.t < ap.apo.t) ? ['Closest', ap.peri] : ap.apo ? ['Farthest', ap.apo] : null
    const size = (2 * Math.atan(1737.4 / ph.dist)) / RAD * 60
    R('dist').innerHTML = `<div class="k">Distance</div><div class="v">${nf.format(Math.round(ph.dist / 100) * 100)}${NB}km</div>
      <div class="bar"><i style="left:${(pct * 100).toFixed(1)}%"></i></div><div class="bar-l"><span>near</span><span>far</span></div>
      <div class="s">${Math.abs(diff) < 0.004 ? 'About average' : `${Math.abs(diff * 100).toFixed(1)}% ${diff > 0 ? 'closer' : 'farther'} than avg.`}</div><div class="s">${nxt ? `${nxt[0]} ${esc(F.day.format(new Date(nxt[1].t)).replace(/^\w+, /, ''))}` : ''}</div><div class="s">Disk ${size.toFixed(1)}′ wide</div>`
    const age = (t - prevNew(t)) / DAY
    const nn = phasesFrom(t, 4).find((p) => p.q === 0)
    R('cycle').innerHTML = `<div class="k">Lunar cycle</div><div class="v">Day ${age.toFixed(1)}</div>
      <div class="bar cyc-bar"><i style="left:${((age / SYNODIC) * 100).toFixed(1)}%"></i></div>
      <div class="bar-l cyc-l">${glyph(0.5)}${glyph(90)}${glyph(180)}${glyph(270)}${glyph(359.5)}</div>
      <div class="s">of ${SYNODIC.toFixed(1)} days</div><div class="s">${nn ? `New moon ${esc(F.day.format(new Date(nn.t)).replace(/^\w+, /, ''))}` : ''}</div>`
  }
  function updatePhases() {
    const t = selT()
    const list = phasesFrom(t, 4)
    R('up-from').textContent = offset === 0 ? '' : `after ${F.day.format(new Date(t))}`
    R('phases').innerHTML = list.map((p, i) => {
      const e = p.q * 360
      return `<button class="row press${i === 0 ? ' first' : ''}" data-go="${Math.round(p.t)}">${glyph(e + (p.q === 0 ? 0.5 : 0), '', p.q === 0.5 && moonEcl(p.t).dist < SUPER_KM)}<div class="tx"><div class="t1">${PHASE_NAMES[p.q * 4]}</div><div class="t2">${esc(F.day.format(new Date(p.t)))} · ${tm(p.t)}</div></div><div class="rt">${rel(p.t)}</div></button>`
    }).join('')
  }

  // ───────────────────────── full moons + stars (ctx.store) ─────────────────────────
  let stars = new Map()      // key -> value
  let starState = 'loading'  // loading | ok | error
  let starErr = ''
  let fullList = []
  let showAll = false
  const dayFmt = (t) => (parts(t).year === parts(now).year ? F.day : F.dayYear).format(new Date(t))
  function renderFulls() {
    fullList = fullMoons(now, 12)
    R('fulls').innerHTML = fullList.slice(0, showAll ? 12 : 6).map((f) => {
      const on = stars.has(`star:${f.key}`)
      const tags = [f.super && '<span class="tag super">Supermoon</span>', f.micro && '<span class="tag">Micromoon</span>', f.blue && '<span class="tag blue">Blue Moon</span>'].filter(Boolean).join('')
      return `<div class="fm"><button class="go press" data-go="${Math.round(f.t)}">${glyph(180, '', f.super)}<div class="tx"><div class="t1">${esc(f.name)}${tags}</div><div class="t2">${esc(dayFmt(f.t))} · ${tm(f.t)}</div></div></button><button class="starb${on ? ' on' : ''}" data-star="${f.key}" aria-pressed="${on}" aria-label="${on ? 'Unstar' : 'Star'} ${esc(f.name)}">${ic('star')}</button></div>`
    }).join('') + (showAll ? '' : `<button class="more press" data-act="more">Show 6 more</button>`)
    renderSaved()
  }
  function renderSaved() {
    const el = R('saved')
    if (starState === 'loading') { el.innerHTML = '<div class="sk"></div>'; return }
    if (starState === 'error') { el.innerHTML = `<div class="err"><span>${esc(starErr || "Couldn't load your starred nights.")}</span><button class="btn sm press" data-act="retry">Retry</button></div>`; return }
    const items = [...stars.values()].filter((v) => v && Number.isFinite(v.t)).sort((a, b) => a.t - b.t)
    if (!items.length) {
      const nf3 = fullList[0]
      el.innerHTML = `<div class="empty">${glyph(180, '', true)}<div class="tx">Star a full moon to keep its countdown here.</div>${nf3 ? `<button class="btn sm press" data-star="${nf3.key}">${ic('star')}Next one</button>` : ''}</div>`
      return
    }
    el.innerHTML = `<div class="lbl">Your moon nights</div><div class="chips">${items.map((v) => {
      const past = v.t < now - DAY
      return `<button class="sv press" data-go="${Math.round(v.t)}">${glyph(180, '', true)}<span><b>${esc(v.name || 'Full Moon')}</b><small>${past ? 'passed · ' + esc(F.day.format(new Date(v.t))) : `${esc(F.day.format(new Date(v.t)))} · ${rel(v.t)}`}</small></span></button>`
    }).join('')}</div>`
  }
  async function loadStars() {
    starState = 'loading'; renderSaved()
    try {
      const rows = await ctx.store.list()
      const m = new Map()
      for (const r of rows || []) if (r && typeof r.key === 'string' && r.key.startsWith('star:') && r.value) m.set(r.key, r.value)
      stars = m
      starState = 'ok'
    } catch (e) {
      starState = 'error'
      starErr = `Couldn't load your starred nights${e?.message ? ` (${String(e.message).replace(/\.$/, '')})` : ''}.`
    }
    if (!alive) return
    renderFulls()
  }
  let undoFn = null, toastT = 0
  function toast(msg, undo) {
    const t = $('.toast')
    t.querySelector('span').textContent = msg
    undoFn = undo || null
    t.querySelector('button').style.display = undo ? '' : 'none'
    t.classList.add('on')
    cancel(toastT)
    toastT = later(() => { t.classList.remove('on'); undoFn = null }, 3600)
  }
  async function toggleStar(key) {
    const f = fullList.find((x) => x.key === key)
    const k = `star:${key}`
    const had = stars.get(k)
    if (had) {
      stars.delete(k); renderFulls()
      try { await ctx.store.delete(k) } catch { stars.set(k, had); renderFulls(); toast("Couldn't remove it. Try again."); return }
      toast(`${had.name || 'Full Moon'} unstarred`, async () => {
        stars.set(k, had); renderFulls()
        try { await ctx.store.put(k, had) } catch { stars.delete(k); renderFulls(); toast("Couldn't restore it.") }
      })
    } else {
      if (!f) return
      const v = { t: Math.round(f.t), name: f.name, savedAt: Date.now() }
      stars.set(k, v); renderFulls()
      const b = R('fulls').querySelector(`[data-star="${key}"]`)
      if (b && !reduced) b.classList.add('pop')
      try { await ctx.store.put(k, v) } catch { stars.delete(k); renderFulls(); toast("Couldn't save. Try again in a moment."); return }
      toast(`${f.name} starred · ${rel(f.t)}`)
    }
  }

  // ───────────────────────── calendar ─────────────────────────
  function renderCal() {
    const sp = parts(selT())
    const cm = calMonth || { y: sp.year, m: sp.month }
    const first = Date.UTC(cm.y, cm.m - 1, 1) / DAY
    const startWd = new Date(first * DAY).getUTCDay()
    const days = new Date(Date.UTC(cm.y, cm.m, 0)).getUTCDate()
    R('cal-title').textContent = F.month.format(new Date(midnightOf(first) + 12 * 3600e3))
    const evs = new Map()
    for (const p of phasesFrom(midnightOf(first - 1), 7)) evs.set(dayNum(p.t), p.q)
    const todayN = dayNum(now), selN = dayNum(selT())
    let h = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => `<div class="wd">${d}</div>`).join('')
    const cells = Math.ceil((startWd + days) / 7) * 7
    for (let i = 0; i < cells; i++) {
      const n = first - startWd + i
      const out = i < startWd || i >= startWd + days
      const t = midnightOf(n) + 21 * 3600e3
      const ph = moonPhase(t)
      const q = evs.get(n)
      const dn = new Date(n * DAY).getUTCDate()
      h += `<button class="cd press${out ? ' out' : ''}${n === todayN ? ' today' : ''}${n === selN ? ' sel' : ''}" data-day="${n}" aria-label="${esc(F.dayLong.format(new Date(midnightOf(n) + 12 * 3600e3)))}">${dn}${glyph(q != null ? q * 360 + (q === 0 ? 0.5 : 0) : ph.elong, '', q === 0.5 && moonEcl(phaseNear(n, q)).dist < SUPER_KM)}${q != null && !out ? `<span class="ev">${['New', '1st Q', 'Full', 'Last Q'][q * 4]}</span>` : ''}</button>`
    }
    R('cal').innerHTML = h
  }
  const phaseNear = (n, q) => { const p = phasesFrom(midnightOf(n), 4).find((x) => x.q === q); return p ? p.t : midnightOf(n) }

  // ───────────────────────── update orchestration ─────────────────────────
  let alive = true
  cleanups.push(() => { alive = false })
  let detailT = 0
  function refreshDetails() {
    updateTonight(); updateTiles(); updatePhases(); renderCal()
  }
  function onTimeChange(soft) {
    updateHero()
    markStrip(false)
    if (soft) { if (!detailT) detailT = later(() => { detailT = 0; refreshDetails() }, 140) } else { cancel(detailT); detailT = 0; refreshDetails() }
  }
  function header() {
    R('date').textContent = F.dayLong.format(new Date(now))
    R('city').textContent = city.name
    R('foot').innerHTML = `Calculated on your device from lunar theory (Meeus).<br>Times for ${esc(city.name)}, ${esc(city.country)} · ${esc(city.tz.replace(/_/g, ' '))}.${south() ? ' Southern-sky view.' : ''}`
  }
  function travelTo(t, opts = {}) {
    offset = Math.max(-1100 * DAY, Math.min(1100 * DAY, Math.round(t - now)))
    if (Math.abs(offset) < 60e3) offset = 0
    calMonth = null
    onTimeChange(false)
    if (opts.top) try { scroller.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }) } catch { scroller.scrollTop = 0 }
  }
  const travelDay = (n) => travelTo(midnightOf(n) + (now - midnightOf(dayNum(now))))
  function fullRefresh() {
    makeFormats(); header(); buildStrip(); updateHero(); refreshDetails(); renderFulls()
  }

  // ───────────────────────── dial gestures ─────────────────────────
  let dragging = false
  let gest = null
  const angleAt = (e) => { const b = dial.getBoundingClientRect(); return Math.atan2(e.clientX - (b.left + b.width / 2), -(e.clientY - (b.top + b.height / 2))) / RAD }
  dial.addEventListener('pointerdown', (e) => {
    const b = dial.getBoundingClientRect()
    const dx = e.clientX - (b.left + b.width / 2), dy = e.clientY - (b.top + b.height / 2)
    const r = Math.hypot(dx, dy)
    gest = { id: e.pointerId, a: angleAt(e), moved: 0, inner: r < moonCss / 2 * 0.98, x: e.clientX, y: e.clientY }
    try { dial.setPointerCapture(e.pointerId) } catch {}
  })
  dial.addEventListener('pointermove', (e) => {
    if (!gest || e.pointerId !== gest.id) return
    const a = angleAt(e)
    let d = a - gest.a
    if (d > 180) d -= 360
    if (d < -180) d += 360
    gest.moved += Math.abs(d)
    if (!dragging && (gest.moved > 4 || Math.hypot(e.clientX - gest.x, e.clientY - gest.y) > 8)) { dragging = true; dial.classList.add('drag') }
    gest.a = a
    if (dragging) {
      offset = Math.max(-1100 * DAY, Math.min(1100 * DAY, offset + (d / 360) * SYNODIC * DAY))
      calMonth = null
      onTimeChange(true)
    }
  })
  const endGest = (e) => {
    if (!gest || (e && e.pointerId !== gest.id)) return
    const g = gest; gest = null
    if (!dragging && g.inner) { seasOn = !seasOn; seasEl.classList.toggle('on', seasOn) }
    if (dragging) { dragging = false; dial.classList.remove('drag'); if (Math.abs(offset) < 30 * 60e3) offset = 0; onTimeChange(false) }
  }
  dial.addEventListener('pointerup', endGest)
  dial.addEventListener('pointercancel', endGest)
  // iOS: keep the page from scrolling while a finger turns the ring
  const stopTouch = (e) => { if (e.cancelable) e.preventDefault() }
  dial.addEventListener('touchmove', stopTouch, { passive: false })
  dial.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
    if (!step) return
    e.preventDefault(); travelDay(dayNum(selT()) + step)
  })

  // ───────────────────────── sheet (place) ─────────────────────────
  const layer = $('.layer'), sheet = $('.sheet'), sbody = $('.sbody'), grab = $('.grab')
  let closeT = 0
  function openSheet(html, bind) {
    cancel(closeT)
    sbody.innerHTML = html
    sbody.scrollTop = 0
    sheet.style.transform = ''
    layer.classList.add('show')
    void layer.offsetWidth
    layer.classList.add('open')
    bind?.(sbody)
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    layer.classList.remove('open')
    sheet.style.transform = ''
    closeT = later(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, reduced ? 0 : 340)
  }
  let scrimDown = false
  const scrim = layer.querySelector('.scrim')
  scrim.addEventListener('pointerdown', () => { scrimDown = true })
  scrim.addEventListener('click', () => { if (scrimDown) closeSheet(); scrimDown = false })
  let sd = null
  function sdStart(e, fromBody) {
    if (fromBody && (sbody.scrollTop > 0 || e.target.closest('input,.seg'))) return
    sd = { y: e.clientY, dy: 0, t: performance.now(), id: e.pointerId, fromBody, active: !fromBody }
    if (!fromBody) { sheet.classList.add('drag'); try { grab.setPointerCapture(e.pointerId) } catch {} }
  }
  function sdMove(e) {
    if (!sd || e.pointerId !== sd.id) return
    sd.dy = Math.max(0, e.clientY - sd.y)
    if (sd.fromBody && !sd.active) {
      if (sd.dy > 12 && sbody.scrollTop <= 0) { sd.active = true; sheet.classList.add('drag'); sd.y = e.clientY; sd.dy = 0 } else return
    }
    sheet.style.transform = `translateY(${sd.dy}px)`
  }
  function sdEnd() {
    if (!sd) return
    const d = sd; sd = null
    sheet.classList.remove('drag')
    if (!d.active) return
    const v = d.dy / Math.max(1, performance.now() - d.t)
    if (d.dy > 110 || (v > 0.6 && d.dy > 30)) closeSheet()
    else sheet.style.transform = ''
  }
  grab.addEventListener('pointerdown', (e) => sdStart(e, false))
  sbody.addEventListener('pointerdown', (e) => sdStart(e, true))
  sheet.addEventListener('pointermove', sdMove)
  sheet.addEventListener('pointerup', sdEnd)
  sheet.addEventListener('pointercancel', sdEnd)

  function cityRows(q) {
    const s = q.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    const list = CITIES.filter((c) => !s || `${c.name} ${c.country}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes(s))
    if (!list.length) return `<div class="empty" style="margin-top:12px"><div class="tx">No city matches “${esc(q)}”. Try a nearby big city in the same time zone.</div></div>`
    return list.map((c) => {
      let lt = ''
      try { lt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: c.tz }).format(new Date(now)).replace(' ', NB) } catch {}
      const on = c.id === city.id
      return `<button class="cl press${on ? ' on' : ''}" data-city="${c.id}"><div class="tx"><b>${esc(c.name)}</b><small>${esc(c.country)}</small></div><span class="tm">${lt}</span>${on ? ic('check') : ''}</button>`
    }).join('')
  }
  function openCity() {
    const segs = [['auto', 'Auto'], ['N', 'North up'], ['S', 'South up']]
    openSheet(`<h3>Where are you watching from?</h3>
      <label class="srch">${ic('search')}<input type="text" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder="Search cities" aria-label="Search cities"></label>
      <div class="seg-l">Moon orientation</div>
      <div class="seg" role="radiogroup">${segs.map(([k, l]) => `<button role="radio" aria-checked="${view === k}" class="${view === k ? 'on' : ''}" data-view="${k}">${l}</button>`).join('')}</div>
      <div class="clist" style="margin-top:8px">${cityRows('')}</div>`, (b) => {
      const inp = b.querySelector('input')
      inp.addEventListener('input', () => { b.querySelector('.clist').innerHTML = cityRows(inp.value) })
    })
  }

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('click', (e) => {
    const t = e.target.closest('button,[data-go]')
    if (!t || !app.contains(t)) return
    const act = t.dataset.act
    if (t.dataset.star) { toggleStar(t.dataset.star); return }
    if (t.dataset.go) { travelTo(+t.dataset.go, { top: true }); return }
    if (t.dataset.day) { const n = +t.dataset.day, ev = n === dayNum(now) ? null : phasesFrom(midnightOf(n), 1)[0]; if (ev && dayNum(ev.t) === n) travelTo(ev.t); else travelDay(n); if (t.classList.contains('cd')) try { scroller.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }) } catch {} return }
    if (t.dataset.city) {
      const c = byId(t.dataset.city)
      if (c && c.id !== city.id) { city = c; try { ctx.setState({ city: c.id }) } catch {} ; fullRefresh(); placeSeas() }
      closeSheet(); return
    }
    if (t.dataset.view) {
      view = t.dataset.view
      try { ctx.setState({ view }) } catch {}
      sbody.querySelectorAll('[data-view]').forEach((b) => { const on = b.dataset.view === view; b.classList.toggle('on', on); b.setAttribute('aria-checked', on) })
      buildRing(ringS); placeSeas(); fullRefresh(); return
    }
    if (act === 'city') openCity()
    else if (act === 'prev') travelDay(dayNum(selT()) - 1)
    else if (act === 'next') travelDay(dayNum(selT()) + 1)
    else if (act === 'now') travelTo(now)
    else if (act === 'retry') loadStars()
    else if (act === 'more') { showAll = true; renderFulls() }
    else if (act === 'undo') { const f = undoFn; undoFn = null; $('.toast').classList.remove('on'); f?.() }
    else if (act === 'cal-prev' || act === 'cal-next') {
      const sp = parts(selT())
      const cm = calMonth || { y: sp.year, m: sp.month }
      let m = cm.m + (act === 'cal-next' ? 1 : -1), y = cm.y
      if (m < 1) { m = 12; y-- } else if (m > 12) { m = 1; y++ }
      calMonth = { y, m }
      renderCal()
    }
  })

  // ───────────────────────── size / compact ─────────────────────────
  let roT = 0, lastW = 0, lastH = 0
  function onResize() {
    const w = root.clientWidth, h = root.clientHeight
    if (w === lastW && h === lastH) return
    lastW = w; lastH = h
    app.classList.toggle('compact', h > 0 && h < 470)
    layoutDial(); updateHero(); markStrip(true)
  }
  let ro = null
  try { ro = new ResizeObserver(() => { if (roT) return; roT = later(() => { roT = 0; onResize() }, 90) }) ; ro.observe(root) } catch {}
  cleanups.push(() => { try { ro?.disconnect() } catch {} })

  // ───────────────────────── clock / lifecycle ─────────────────────────
  let tick = 0
  function startClock() {
    stopClock()
    tick = setInterval(() => {
      const prevDay = dayNum(now)
      now = Date.now()
      if (dayNum(now) !== prevDay) { fullRefresh(); return }
      header(); updateHero()
      if (!dragging) refreshDetails()
    }, 30000)
  }
  function stopClock() { if (tick) clearInterval(tick); tick = 0 }
  cleanups.push(stopClock)
  const offP = ctx.onPause?.(() => { stopClock(); app.classList.add('paused'); cancelAnimationFrame(raf); raf = 0 })
  const offR = ctx.onResume?.(() => {
    app.classList.remove('paused')
    const prevDay = dayNum(now)
    now = Date.now()
    if (dayNum(now) !== prevDay) fullRefresh(); else { header(); updateHero(); refreshDetails(); renderFulls() }
    startClock(); kick()
  })
  const offT = ctx.onThemeChange?.(() => { applyVars(); moonDirty = true; kick() })
  cleanups.push(() => { try { offP?.() } catch {} try { offR?.() } catch {} try { offT?.() } catch {} })
  if (ctx.paused) app.classList.add('paused')

  // ───────────────────────── boot ─────────────────────────
  makeFormats()
  header()
  lastW = root.clientWidth; lastH = root.clientHeight
  app.classList.toggle('compact', lastH > 0 && lastH < 470)
  layoutDial()
  buildStrip()
  updateHero()
  drawMoon(curPh)
  refreshDetails()
  renderFulls()
  if (!ctx.paused) startClock()
  await loadStars()
}
