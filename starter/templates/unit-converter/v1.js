// nexow:mobile-ready
// Unit Converter — a tape-measure converter. A yellow "tape" card holds the quantity you type
// and its conversion; drag the ruler along its bottom edge to scrub the value (with a flick of
// momentum), swap the direction, or pick any unit from a sheet that previews the answer in
// each one. Seven families: length, weight, temperature, cooking (volume ↔ weight through the
// density of the ingredient), speed, area and data. Below the tape: a "for scale" comparison
// (or a thermometer for temperatures, or ingredient chips for cooking), one-tap quick picks,
// the value in every unit of the family, and pinned conversions.
//
// MATH: every unit maps to the family's base (m, g, °C, g-of-ingredient, m/s, m², byte) with a
//   factor, temperature with offset functions, cooking volumes with ml × density (g/ml).
//
// STORAGE (ctx.store — one key per pin, merge-friendly across devices)
//   pin:<id> -> { cat, v, from, to, ing?, at, sample?: true }
//   meta     -> { seeded: true }    the three example pins are only ever added once
// ctx.state keeps UI prefs: cat, conv: { <cat>: { v, from, to } }, ing, precise.
// Nothing touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('ucw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  let alive = true
  ctx.onCleanup(() => { alive = false; cleanups.forEach((f) => { try { f() } catch {} }) })
  const timers = new Set()
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (alive) fn() }, ms); timers.add(id); return id }
  const cancel = (id) => { if (id) { clearTimeout(id); timers.delete(id) } }
  cleanups.push(() => { timers.forEach((id) => clearTimeout(id)); timers.clear() })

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
  const P = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: tape-measure yellow + graphite ink, with the tape's red index mark.
    const yel = '#ffcf26'
    const ink = '#1c1a15'
    const bg = dark ? mix(bg0, '#12110e', 0.7) : mix(bg0, '#f4f1e8', 0.9)
    const sf = dark ? mix(bg, '#ffffff', 0.05) : '#ffffff'
    Object.assign(P, {
      yel, ink, red: dark ? '#ff5a3c' : '#d93a1f',
      tick: dark ? '#ece5cf' : ink,
      tape: dark ? '#22201a' : '#f5c116'
    })
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.09) : mix('#ffffff', '#e8e1cc', 0.5),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.47),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#3a3010', 0.11),
      '--yel': yel,
      '--yel-ink': dark ? yel : '#8a6400',
      '--yel-soft': dark ? mix(bg, yel, 0.16) : mix('#ffffff', yel, 0.22),
      '--ink': ink,
      '--chip-on-bg': dark ? yel : ink,
      '--chip-on-tx': dark ? ink : yel,
      '--red': P.red,
      '--hero': dark ? 'linear-gradient(165deg,#24221b 0%,#191813 100%)' : 'linear-gradient(165deg,#ffd84a 0%,#ffcb1f 60%,#fcc417 100%)',
      '--hero-tx': dark ? '#f3eedd' : ink,
      '--hero-mu': dark ? 'rgba(243,238,221,.58)' : 'rgba(28,26,21,.6)',
      '--hero-out': dark ? yel : ink,
      '--hero-line': dark ? 'rgba(255,207,38,.16)' : 'rgba(28,26,21,.14)',
      '--hero-pill': dark ? 'rgba(255,255,255,.07)' : 'rgba(255,255,255,.5)',
      '--hero-bd': dark ? `1px solid ${mix(bg, yel, 0.2)}` : '1px solid transparent',
      '--tape': P.tape,
      '--shadow': dark ? 'none' : '0 1px 2px rgba(50,40,10,.05), 0 8px 24px rgba(50,40,10,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(25,22,10,.34)',
      '--toast': dark ? '#2b2920' : ink
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── units ─────────────────────────
  const LOC = 'en-US'
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    length: '<path d="M3.5 15.5L15.5 3.5l5 5-12 12z"/><path d="M7.5 11.5l2 2M10 9l1.5 1.5M12.5 6.5l2 2"/>',
    weight: '<path d="M9 7.5a3 3 0 1 1 6 0"/><path d="M6.5 9.5h11l2 10h-15z"/>',
    temp: '<path d="M10 4.5a2 2 0 1 1 4 0v9.3a4 4 0 1 1-4 0z"/><path d="M12 10v6"/>',
    cooking: '<path d="M5 6.5h11v7a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M16 8.5h2a2 2 0 0 1 0 4h-2M8.5 10h3M8.5 13h2"/>',
    speed: '<path d="M4.5 17a8 8 0 1 1 15 0"/><path d="M12 13.5l4-4.5"/><circle cx="12" cy="14" r="1"/>',
    area: '<rect x="4.5" y="4.5" width="15" height="15" rx="2"/><path d="M4.5 12h15M12 4.5v15"/>',
    data: '<ellipse cx="12" cy="6" rx="7" ry="2.5"/><path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>',
    swap: '<path d="M8 4.5v15M4.5 16l3.5 3.5 3.5-3.5M16 19.5v-15M12.5 8L16 4.5 19.5 8"/>',
    chev: '<path d="M8 10l4 4 4-4"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    pin: '<path d="M7 4.5h10v15.5l-5-3.8-5 3.8z"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    arrow: '<path d="M5 12h13M13 7l5 5-5 5"/>'
  }
  const L = (id, sym, name, f, x) => ({ id, sym, name, f, ...x })
  const CATS = [
    { id: 'length', label: 'Length', base: 'm', def: { v: 5, from: 'km', to: 'mi' }, units: [
      L('mm', 'mm', 'Millimeters', 0.001), L('cm', 'cm', 'Centimeters', 0.01), L('m', 'm', 'Meters', 1), L('km', 'km', 'Kilometers', 1000),
      L('in', 'in', 'Inches', 0.0254), L('ft', 'ft', 'Feet', 0.3048), L('yd', 'yd', 'Yards', 0.9144), L('mi', 'mi', 'Miles', 1609.344), L('nmi', 'nmi', 'Nautical miles', 1852)] },
    { id: 'weight', label: 'Weight', base: 'g', def: { v: 1, from: 'kg', to: 'lb' }, units: [
      L('mg', 'mg', 'Milligrams', 0.001), L('g', 'g', 'Grams', 1), L('kg', 'kg', 'Kilograms', 1000), L('t', 't', 'Metric tons', 1e6),
      L('oz', 'oz', 'Ounces', 28.349523125), L('lb', 'lb', 'Pounds', 453.59237), L('st', 'st', 'Stone', 6350.29318), L('ton', 'US ton', 'US tons', 907184.74)] },
    { id: 'temp', label: 'Temp', name: 'Temperature', base: '°C', def: { v: 350, from: 'F', to: 'C' }, units: [
      L('C', '°C', 'Celsius', 1, { to: (v) => v, from: (c) => c, min: -273.15 }),
      L('F', '°F', 'Fahrenheit', 1, { to: (v) => (v - 32) * 5 / 9, from: (c) => c * 9 / 5 + 32, min: -459.67 }),
      L('K', 'K', 'Kelvin', 1, { to: (v) => v - 273.15, from: (c) => c + 273.15, min: 0 })] },
    { id: 'cooking', label: 'Cooking', base: 'g', def: { v: 1, from: 'cup', to: 'g' }, units: [
      L('tsp', 'tsp', 'Teaspoons', 4.92892159375, { k: 'v', frac: true }), L('tbsp', 'tbsp', 'Tablespoons', 14.78676478125, { k: 'v', frac: true }),
      L('floz', 'fl oz', 'Fluid ounces', 29.5735295625, { k: 'v', frac: true }), L('cup', 'cup', 'Cups', 236.5882365, { k: 'v', frac: true, pl: 'cups' }),
      L('pt', 'pt', 'Pints', 473.176473, { k: 'v', frac: true }), L('qt', 'qt', 'Quarts', 946.352946, { k: 'v', frac: true }),
      L('ml', 'mL', 'Milliliters', 1, { k: 'v' }), L('l', 'L', 'Liters', 1000, { k: 'v' }),
      L('g', 'g', 'Grams', 1, { k: 'm' }), L('kg', 'kg', 'Kilograms', 1000, { k: 'm' }), L('oz', 'oz', 'Ounces', 28.349523125, { k: 'm' }), L('lb', 'lb', 'Pounds', 453.59237, { k: 'm' })] },
    { id: 'speed', label: 'Speed', base: 'm/s', def: { v: 100, from: 'kmh', to: 'mph' }, units: [
      L('kmh', 'km/h', 'Kilometers per hour', 1 / 3.6), L('mph', 'mph', 'Miles per hour', 0.44704), L('ms', 'm/s', 'Meters per second', 1),
      L('kn', 'kn', 'Knots', 1852 / 3600), L('fts', 'ft/s', 'Feet per second', 0.3048), L('mach', 'Mach', 'Mach (sea level, 15 °C)', 340.29)] },
    { id: 'area', label: 'Area', base: 'm²', def: { v: 1, from: 'ac', to: 'm2' }, units: [
      L('cm2', 'cm²', 'Square centimeters', 1e-4), L('m2', 'm²', 'Square meters', 1), L('ha', 'ha', 'Hectares', 1e4), L('km2', 'km²', 'Square kilometers', 1e6),
      L('in2', 'in²', 'Square inches', 0.00064516), L('ft2', 'ft²', 'Square feet', 0.09290304), L('yd2', 'yd²', 'Square yards', 0.83612736),
      L('ac', 'ac', 'Acres', 4046.8564224), L('mi2', 'mi²', 'Square miles', 2589988.110336)] },
    { id: 'data', label: 'Data', base: 'B', def: { v: 1, from: 'GB', to: 'MB' }, units: [
      L('bit', 'bit', 'Bits', 0.125), L('B', 'B', 'Bytes', 1), L('KB', 'KB', 'Kilobytes', 1e3), L('MB', 'MB', 'Megabytes', 1e6), L('GB', 'GB', 'Gigabytes', 1e9),
      L('TB', 'TB', 'Terabytes', 1e12), L('KiB', 'KiB', 'Kibibytes', 1024), L('MiB', 'MiB', 'Mebibytes', 1048576), L('GiB', 'GiB', 'Gibibytes', 1073741824),
      L('Mb', 'Mb', 'Megabits', 125000)] }
  ]
  const CAT = Object.fromEntries(CATS.map((c) => [c.id, c]))
  const unitOf = (c, id) => CAT[c].units.find((u) => u.id === id)
  // grams per milliliter — typical kitchen averages (spooned & leveled, packed for brown sugar)
  const INGS = [
    { id: 'water', name: 'Water', d: 1 }, { id: 'flour', name: 'Flour', long: 'all-purpose flour', d: 0.528 },
    { id: 'sugar', name: 'Sugar', long: 'granulated sugar', d: 0.845 }, { id: 'brown', name: 'Brown sugar', long: 'packed brown sugar', d: 0.93 },
    { id: 'butter', name: 'Butter', d: 0.959 }, { id: 'milk', name: 'Milk', d: 1.035 }, { id: 'honey', name: 'Honey', d: 1.42 },
    { id: 'oil', name: 'Olive oil', d: 0.913 }, { id: 'rice', name: 'Rice', long: 'uncooked white rice', d: 0.782 },
    { id: 'oats', name: 'Oats', long: 'rolled oats', d: 0.38 }, { id: 'cocoa', name: 'Cocoa', long: 'cocoa powder', d: 0.36 },
    { id: 'powdered', name: 'Powdered sugar', d: 0.507 }
  ]
  const ING = Object.fromEntries(INGS.map((g) => [g.id, g]))
  const PAIR = { km: 'mi', mi: 'km', m: 'ft', ft: 'm', cm: 'in', in: 'cm', mm: 'in', yd: 'm', nmi: 'km', kg: 'lb', lb: 'kg', g: 'oz', oz: 'g', st: 'kg', t: 'ton', ton: 't', mg: 'g',
    C: 'F', F: 'C', K: 'C', cup: 'g', tbsp: 'g', tsp: 'g', floz: 'ml', pt: 'ml', qt: 'l', ml: 'cup', l: 'qt', kmh: 'mph', mph: 'kmh', ms: 'kmh', kn: 'kmh', fts: 'ms', mach: 'kmh',
    m2: 'ft2', ft2: 'm2', ha: 'ac', ac: 'ha', km2: 'mi2', mi2: 'km2', cm2: 'in2', in2: 'cm2', yd2: 'm2', GB: 'MB', MB: 'KB', TB: 'GB', KB: 'B', B: 'bit', bit: 'B', GiB: 'GB', MiB: 'MB', KiB: 'KB', Mb: 'MB' }
  const pairFor = (c, id) => {
    if (c === 'cooking') return unitOf(c, id).k === 'v' ? 'g' : 'cup' // the kitchen question is volume ↔ weight
    const p = PAIR[id]
    return p && unitOf(c, p) ? p : CAT[c].units.find((u) => u.id !== id).id
  }

  function toBase(c, u, v, ing) {
    if (u.to) return u.to(v)
    if (c === 'cooking' && u.k === 'v') return v * u.f * (ING[ing]?.d || 1)
    return v * u.f
  }
  function fromBase(c, u, b, ing) {
    if (u.from) return u.from(b)
    if (c === 'cooking' && u.k === 'v') return b / (u.f * (ING[ing]?.d || 1))
    return b / u.f
  }
  const conv = (c, v, fromId, toId, ing) => fromBase(c, unitOf(c, toId), toBase(c, unitOf(c, fromId), v, ing), ing)

  const QUICK = {
    length: [['A 5K', 5, 'km'], ['Marathon', 42.195, 'km'], ['6 feet tall', 6, 'ft'], ['Everest', 8849, 'm'], ['100 m dash', 100, 'm'], ['A mile', 1, 'mi']],
    weight: [['Carry-on bag', 7, 'kg'], ['Newborn', 7.5, 'lb'], ['A stone', 1, 'st'], ['Bag of flour', 5, 'lb'], ['Gold bar', 12.4, 'kg'], ['Pound of butter', 1, 'lb']],
    temp: [['Oven 350 °F', 350, 'F'], ['Fever 100.4 °F', 100.4, 'F'], ['Body 37 °C', 37, 'C'], ['Room 20 °C', 20, 'C'], ['Absolute zero', 0, 'K'], ['−40°', -40, 'C']],
    cooking: [['1 cup flour', 1, 'cup', 'flour'], ['1 stick butter', 8, 'tbsp', 'butter'], ['2 tbsp honey', 2, 'tbsp', 'honey'], ['500 g sugar', 500, 'g', 'sugar'], ['Pint of milk', 1, 'pt', 'milk'], ['¾ cup oats', 0.75, 'cup', 'oats']],
    speed: [['Highway 65 mph', 65, 'mph'], ['100 km/h', 100, 'kmh'], ['Jog 10 km/h', 10, 'kmh'], ['Mach 1', 1, 'mach'], ['Jet cruise 480 kn', 480, 'kn'], ['Bolt’s top speed', 12.4, 'ms']],
    area: [['An acre', 1, 'ac'], ['800 ft² apartment', 800, 'ft2'], ['A hectare', 1, 'ha'], ['Tennis court', 261, 'm2'], ['Central Park', 843, 'ac'], ['A square mile', 1, 'mi2']],
    data: [['1 GB', 1, 'GB'], ['Phone photo', 3.5, 'MB'], ['4K movie', 20, 'GB'], ['1 TB drive', 1, 'TB'], ['Floppy disk', 1.44, 'MB'], ['100 Mb', 100, 'Mb']]
  }
  // "For scale" yardsticks in base units (approximate, everyday objects)
  const SCALE = {
    length: [['a paperclip', 0.033], ['a credit card', 0.0856], ['a door', 2.03], ['a school bus', 12.2], ['a football field', 91.44], ['the Eiffel Tower', 330], ['Mount Everest', 8849], ['a marathon', 42195], ['Earth’s circumference', 40075000], ['the Moon’s distance', 384400000]],
    weight: [['a paperclip', 1], ['an AA battery', 23], ['an apple', 180], ['a house cat', 4500], ['an adult', 70000], ['a car', 1500000], ['an elephant', 6000000], ['a blue whale', 150000000]],
    speed: [['a snail', 0.013], ['walking pace', 1.4], ['a jogger', 3], ['a cyclist', 6], ['city traffic', 13.9], ['highway traffic', 27.8], ['a bullet train', 89], ['an airliner', 250], ['the speed of sound', 340.29], ['the ISS', 7660]],
    area: [['a letter page', 0.0603], ['a parking space', 12.5], ['a tennis court', 260.9], ['a soccer pitch', 7140], ['Central Park', 3410000], ['Manhattan', 59100000]],
    data: [['a text message', 140], ['a page of text', 2000], ['a phone photo', 3e6], ['an MP3 song', 4e6], ['an HD movie', 4e9], ['a 4K movie', 2e10]]
  }

  // ───────────────────────── formatting ─────────────────────────
  const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' }
  const nfCache = new Map()
  const nfx = (o) => { const k = JSON.stringify(o); if (!nfCache.has(k)) nfCache.set(k, new Intl.NumberFormat(LOC, o)); return nfCache.get(k) }
  let precise = false
  function fmt(v, sig) {
    if (!Number.isFinite(v)) return '—'
    const a = Math.abs(v)
    if (a < 1e-250) return '0'
    const s = sig || (precise ? 10 : 6)
    if (a >= 1e12 || a < 1e-6) {
      const [m, e] = v.toExponential(Math.min(s, 8) - 1).split('e')
      const mm = String(Number(m))
      return `${mm} × 10${String(Number(e)).split('').map((ch) => SUP[ch] || ch).join('')}`
    }
    if (a >= 10 ** s) return nfx({ maximumFractionDigits: 0 }).format(v)
    return nfx({ maximumSignificantDigits: s }).format(v)
  }
  // kitchen numbers read better at 4 significant digits (unless Precise is on)
  const fmtq = (v, c) => fmt(v, c === 'cooking' && !precise ? 4 : 0)
  const fmtIn = (v) => {
    if (!Number.isFinite(v)) return ''
    const a = Math.abs(v)
    if (a >= 1e15 || (a > 0 && a < 1e-6)) return String(v)
    return nfx({ maximumFractionDigits: 6 }).format(Number(v.toPrecision(12)))
  }
  const FR = { '1/8': '⅛', '1/4': '¼', '1/3': '⅓', '3/8': '⅜', '1/2': '½', '5/8': '⅝', '2/3': '⅔', '3/4': '¾', '7/8': '⅞' }
  const FRV = Object.entries(FR).map(([k, g]) => { const [n, d] = k.split('/').map(Number); return [n / d, g] })
  // nearest kitchen fraction: "1 ½" — null when it would not be within ~3 %
  function fracText(v, tol = 0.03, eighths = false) {
    if (!(v > 0) || v >= 1000) return null
    let w = Math.floor(v), f = v - w, best = null, err = 1
    if (f < 0.0625) { best = ''; err = f } else if (f > 0.9375) { w += 1; best = ''; err = 1 - f }
    for (const [x, g] of FRV) { if (eighths && (g === '⅓' || g === '⅔')) continue; const e = Math.abs(f - x); if (e < err) { err = e; best = g } }
    if (best === null) return null
    if (err > Math.max(v * tol, 0.004)) return null
    if (!w && !best) return null
    return (w ? String(w) : '') + (w && best ? ' ' : '') + best
  }
  const decs = (s) => { const t = String(s); const i = t.indexOf('.'); return i < 0 ? (t.includes('e-') ? Number(t.split('e-')[1]) : 0) : t.length - i - 1 }
  const UNI = { '½': ' 1/2', '¼': ' 1/4', '¾': ' 3/4', '⅓': ' 1/3', '⅔': ' 2/3', '⅛': ' 1/8', '⅜': ' 3/8', '⅝': ' 5/8', '⅞': ' 7/8' }
  function parse(s) {
    let t = String(s || '').trim().replace(/[½¼¾⅓⅔⅛⅜⅝⅞]/g, (c) => UNI[c]).replace(/,/g, '').replace(/[−–]/g, '-').replace(/\s+/g, ' ').trim()
    if (!t) return { empty: true }
    let m = /^(-?)(\d+) (\d+)\/(\d+)$/.exec(t)
    if (m) return { v: (m[1] ? -1 : 1) * (Number(m[2]) + Number(m[3]) / Number(m[4])) }
    m = /^(-?\d*\.?\d+)\/(\d*\.?\d+)$/.exec(t)
    if (m) return Number(m[2]) ? { v: Number(m[1]) / Number(m[2]) } : { bad: true }
    // k = thousand, M = million (a lowercase m would read as meters, so it is not a suffix)
    m = /^(-?\d*\.?\d+(?:[eE][+-]?\d+)?)\s*([kKM])?$/.exec(t)
    if (m) { const mul = m[2] === 'M' ? 1e6 : m[2] ? 1e3 : 1; return { v: Number(m[1]) * mul } }
    return { bad: true }
  }

  // ───────────────────────── model ─────────────────────────
  const S0 = (ctx.state && typeof ctx.state === 'object') ? ctx.state : {}
  let cat = CAT[S0.cat] ? S0.cat : 'length'
  const convs = {}
  for (const c of CATS) {
    const s = S0.conv && S0.conv[c.id]
    const ok = s && unitOf(c.id, s.from) && unitOf(c.id, s.to) && Number.isFinite(Number(s.v))
    convs[c.id] = ok ? { v: Number(s.v), from: s.from, to: s.to } : { ...c.def }
  }
  let ing = ING[S0.ing] ? S0.ing : 'flour'
  precise = !!S0.precise
  let inputBad = false, inputEmpty = false
  const cur = () => convs[cat]
  const minOf = (c, uid) => { const u = unitOf(c, uid); return u.min !== undefined ? u.min : 0 }

  let persistT = 0
  function persist() {
    cancel(persistT)
    persistT = later(flush, 300)
  }
  function flush() { persistT = 0; try { ctx.setState({ cat, conv: convs, ing, precise }) } catch {} }
  cleanups.unshift(() => { if (persistT) flush() })

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'uc-app'
  app.innerHTML = `
<style>
#root.ucw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.ucw>#uc-app{overflow:hidden!important;min-height:0}
#uc-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
#uc-app input{-webkit-user-select:text;user-select:text}
#uc-app *{box-sizing:border-box}
#root #uc-app [hidden]{display:none!important}
#root #uc-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s,background .2s,color .2s,opacity .2s;touch-action:manipulation}
#root #uc-app :is(svg,canvas){max-height:none!important;max-width:none!important}
#root #uc-app :is(h1,h2,h3,p,label,li,span,b){overflow-wrap:normal}
#root #uc-app :is(.cat,.ubtn,.swap,.hbtn,.qp,.ing,.row,.pin-row,.prec,.err button,.bn button,.u-row):active{transform:scale(.965)}
#uc-app .ic{width:20px;height:20px;flex:none}
#uc-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
/* header */
#uc-app .hd{display:flex;align-items:center;gap:10px;padding:2px 2px 12px}
#uc-app .hd .t{flex:1;min-width:0}
#uc-app .hd h1{margin:0;font-size:26px;line-height:1.1;font-weight:800;letter-spacing:-.02em;display:flex;align-items:center;gap:8px}
#uc-app .hd h1 i{display:inline-block;width:22px;height:8px;border-radius:2px;background:repeating-linear-gradient(90deg,var(--ink) 0 1.5px,transparent 1.5px 4px),var(--yel);box-shadow:inset 0 -3px 0 var(--yel)}
#uc-app .hd p{margin:3px 0 0;font-size:13px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #uc-app .prec{height:36px;padding:0 13px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:13px;font-weight:750;color:var(--mu);display:flex;align-items:center;gap:6px}
#uc-app .prec i{width:8px;height:8px;border-radius:50%;background:var(--hair);transition:background .2s}
#root #uc-app .prec.on{color:var(--tx)}
#uc-app .prec.on i{background:var(--red)}
/* category rail */
#root #uc-app .rail{display:flex;gap:8px;overflow-x:auto;overflow-y:hidden;margin:0 -16px 14px;padding:2px 16px 4px;scrollbar-width:none;scroll-snap-type:x proximity;scroll-padding:0 16px;touch-action:pan-x pan-y;max-width:none!important}
#uc-app .rail::-webkit-scrollbar{display:none}
#root #uc-app .cat{flex:none;display:flex;align-items:center;gap:7px;height:40px;padding:0 15px 0 12px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14.5px;font-weight:700;scroll-snap-align:start;max-width:none!important}
#uc-app .cat .ic{width:18px;height:18px;color:var(--mu)}
#root #uc-app .cat.on{background:var(--chip-on-bg);color:var(--chip-on-tx);box-shadow:none;border-color:transparent}
#uc-app .cat.on .ic{color:var(--chip-on-tx)}
/* tape hero */
#uc-app .hero{position:relative;border-radius:24px;background:var(--hero);border:var(--hero-bd);color:var(--hero-tx);box-shadow:${'0 12px 30px rgba(120,90,0,.18)'};overflow:hidden;isolation:isolate}
#uc-app .hero.dk{box-shadow:none}
#uc-app .hero::before{content:"";position:absolute;inset:0;z-index:-1;background:radial-gradient(90% 60% at 100% 0%,rgba(255,255,255,.28),transparent 60%)}
#uc-app .hero.dk::before{background:radial-gradient(90% 60% at 100% 0%,rgba(255,207,38,.1),transparent 60%)}
#uc-app .blk{padding:14px 18px 0}
#uc-app .blk.to{padding-top:6px}
#uc-app .bl-top{display:flex;align-items:center;gap:8px;min-height:34px}
#uc-app .bl-top .lab{font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--hero-mu);width:38px;flex:none}
#root #uc-app .ubtn{display:flex;align-items:center;gap:6px;height:34px;padding:0 8px 0 12px;border-radius:17px;background:var(--hero-pill);font-size:14px;font-weight:700;min-width:0;max-width:calc(100% - 46px)!important}
#uc-app .ubtn b{font-weight:850}
#uc-app .ubtn span{opacity:.62;overflow:hidden;text-overflow:ellipsis;font-weight:600}
#uc-app .ubtn .ic{width:16px;height:16px;opacity:.6}
#uc-app .bl-top .sp{flex:1}
#root #uc-app .hbtn{flex:none;width:36px;height:36px;border-radius:18px;display:flex;align-items:center;justify-content:center;background:var(--hero-pill)}
#uc-app .hbtn .ic{width:18px;height:18px}
#root #uc-app .hbtn.on{background:var(--hero-tx);color:var(--yel)}
#uc-app .hbtn.on .ic{fill:currentColor}
#root #uc-app .hero.dk .hbtn.on{background:var(--yel);color:var(--ink)}
#uc-app .hbtn.bump{animation:uc-bump .38s}
#root #uc-app .hin{display:block;width:100%;height:56px;min-height:0;margin:2px 0 0;padding:0;border:0;outline:0;background:transparent;color:var(--hero-tx);font:inherit;font-size:44px!important;font-weight:800;letter-spacing:-.03em;caret-color:var(--red);border-radius:0}
#root #uc-app .hin::placeholder{color:var(--hero-mu)}
#uc-app .hin.m{font-size:36px!important}
#uc-app .hin.s{font-size:28px!important}
#uc-app .mid{position:relative;height:30px;margin:2px 18px 6px}
#uc-app .mid::before{content:"";position:absolute;left:0;right:0;top:50%;border-top:1.5px dashed var(--hero-line)}
#root #uc-app .swap{position:absolute;right:0;top:50%;width:44px;height:44px;margin-top:-22px;border-radius:22px;background:var(--hero-tx);color:var(--yel);display:flex;align-items:center;justify-content:center;box-shadow:0 4px 12px rgba(0,0,0,.18);transition:transform .35s cubic-bezier(.3,1.4,.4,1)}
#root #uc-app .hero.dk .swap{background:var(--yel);color:var(--ink)}
#uc-app .out{display:flex;align-items:baseline;gap:8px;min-height:56px;margin-top:2px;white-space:nowrap;overflow:hidden}
#uc-app .ov{font-size:44px;font-weight:850;letter-spacing:-.03em;line-height:56px;color:var(--hero-out);overflow:hidden;text-overflow:ellipsis}
#uc-app .ov.m{font-size:36px}
#uc-app .ov.s{font-size:28px}
#uc-app .ov.bad{color:var(--hero-mu)}
#uc-app .ov.pop{animation:uc-pop .32s cubic-bezier(.2,.8,.2,1)}
#uc-app .ou{font-size:18px;font-weight:750;color:var(--hero-mu);flex:none}
#uc-app .sub{display:flex;flex-wrap:wrap;gap:4px 12px;padding:2px 18px 12px;font-size:13px;color:var(--hero-mu);min-height:30px}
#uc-app .sub b{color:var(--hero-tx);font-weight:750}
#uc-app .sub .warn{color:var(--red);font-weight:700}
#uc-app .tape{position:relative;height:66px;background:var(--tape);border-top:1px solid var(--hero-line);touch-action:pan-y;cursor:ew-resize}
#uc-app .tape:focus{outline:none}
#uc-app .tape:focus-visible{outline:2px solid var(--red);outline-offset:-3px}
#root #uc-app .tape canvas{display:block;width:100%;height:66px}
/* cards */
#uc-app .card{margin-top:14px;padding:14px 16px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:uc-in .4s both}
#uc-app .c-hd{display:flex;align-items:center;gap:8px;margin-bottom:10px}
#uc-app .c-hd h2{flex:1;margin:0;font-size:16px;font-weight:800;letter-spacing:-.01em}
#uc-app .c-hd small{font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap}
/* for scale */
#uc-app .sc{display:flex;align-items:center;gap:14px}
#uc-app .sc .x{flex:none;font-size:34px;font-weight:850;letter-spacing:-.03em;line-height:1}
#uc-app .sc .x small{font-size:20px;color:var(--mu);margin-left:1px}
#uc-app .sc .w{flex:1;min-width:0}
#uc-app .sc .w b{display:block;font-size:15px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#uc-app .sc .w span{display:block;font-size:12.5px;color:var(--mu);margin-top:2px}
#uc-app .blocks{display:flex;gap:4px;margin-top:12px}
#uc-app .blocks i{flex:1;height:10px;border-radius:3px;background:var(--sf2);overflow:hidden;position:relative}
#uc-app .blocks i b{position:absolute;left:0;top:0;bottom:0;background:var(--yel);border-radius:3px;transition:width .35s}
/* thermometer */
#uc-app .th{position:relative;height:102px;margin:4px 2px 0}
#uc-app .th .bar{position:absolute;left:0;right:0;top:44px;height:12px;border-radius:6px;background:linear-gradient(90deg,#4f8cff 0%,#7cc4ff 13%,#ffe066 30%,#ff9f43 55%,#ff5a3c 80%,#b8201a 100%)}
#uc-app .th .mk{position:absolute;top:38px;width:0;height:24px}
#uc-app .th .mk::before{content:"";position:absolute;left:-1px;top:0;width:2px;height:24px;border-radius:1px;background:var(--tx);opacity:.35}
#root #uc-app .th .mk span{max-width:none!important;position:absolute;left:0;transform:translateX(-50%);font-size:11px;line-height:1.2;color:var(--mu);font-weight:650;white-space:nowrap;text-align:center}
#root #uc-app .th .mk.up span{bottom:30px}
#root #uc-app .th .mk.dn span{top:30px}
#root #uc-app .th .mk.l span{transform:none}
#root #uc-app .th .mk.r span{transform:translateX(-100%);text-align:right}
#uc-app .th .mk span b{display:block;color:var(--tx);font-weight:750}
#uc-app .th .pinv{position:absolute;top:34px;width:0;height:32px;transition:left .3s cubic-bezier(.2,.8,.2,1)}
#uc-app .th .pinv::before{content:"";position:absolute;left:-10px;top:6px;width:20px;height:20px;border-radius:50%;background:var(--sf);border:4px solid var(--red);box-shadow:0 2px 6px rgba(0,0,0,.25)}
#uc-app .t-note{margin:2px 0 0;font-size:13.5px;font-weight:650}
#uc-app .t-note span{color:var(--mu);font-weight:550}
/* ingredients */
#uc-app .ings{display:flex;flex-wrap:wrap;gap:8px}
#root #uc-app .ing{height:36px;padding:0 13px;border-radius:18px;background:var(--sf2);font-size:14px;font-weight:650}
#root #uc-app .ing.on{background:var(--chip-on-bg);color:var(--chip-on-tx)}
#uc-app .ing-n{margin:10px 2px 0;margin-bottom:0;font-size:12px;color:var(--mu);line-height:1.4}
/* quick picks */
#uc-app .qps{display:flex;flex-wrap:wrap;gap:8px}
#root #uc-app .qp{height:36px;padding:0 13px;border-radius:18px;background:var(--yel-soft);color:var(--tx);font-size:13.5px;font-weight:650;display:flex;align-items:center;gap:6px}
#uc-app .qp i{width:6px;height:6px;border-radius:50%;background:var(--yel-ink);flex:none}
/* every unit */
#root #uc-app .row{display:flex;align-items:center;gap:12px;width:100%;min-height:46px;padding:0 8px 0 6px;border-radius:13px;text-align:left;animation:uc-in .35s both}
#uc-app .row .sy{flex:none;min-width:48px;height:26px;padding:0 7px;border-radius:8px;background:var(--sf2);display:flex;align-items:center;justify-content:center;font-size:12.5px;font-weight:800}
#uc-app .row .nm{flex:1;min-width:0;font-size:14.5px;color:var(--mu);overflow:hidden;text-overflow:ellipsis}
#uc-app .row .vv{flex:none;font-size:15.5px;font-weight:750;max-width:52%!important;overflow:hidden;text-overflow:ellipsis}
#root #uc-app .row.to{background:var(--yel-soft)}
#uc-app .row.to .sy{background:var(--chip-on-bg);color:var(--chip-on-tx)}
#uc-app .row.to .nm{color:var(--tx);font-weight:650}
#uc-app .row.from .sy{box-shadow:inset 0 0 0 1.5px var(--red);background:transparent;color:var(--red)}
#uc-app .grp{font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--mu);padding:10px 4px 4px}
/* pins */
#root #uc-app .pin-row{display:flex;align-items:center;gap:12px;width:100%;min-height:58px;padding:6px 0;border-top:1px solid var(--hair);text-align:left;animation:uc-in .35s both}
#root #uc-app .pin-row:first-child{border-top-color:transparent}
#uc-app .pin-row .pi{flex:none;width:38px;height:38px;border-radius:12px;background:var(--yel-soft);color:var(--yel-ink);display:flex;align-items:center;justify-content:center}
#uc-app .pin-row .pi .ic{width:19px;height:19px}
#uc-app .pin-row .pt{flex:1;min-width:0}
#uc-app .pin-row .pt div{font-size:15px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:5px}
#uc-app .pin-row .pt div .ic{width:14px;height:14px;color:var(--mu)}
#uc-app .pin-row .pt div b{font-weight:800}
#uc-app .pin-row .pt>span{display:block;font-size:12.5px;color:var(--mu);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#uc-app .tag{display:inline-block;font-size:10px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ink);background:var(--yel);border-radius:6px;padding:2px 5px;margin-right:6px;vertical-align:1px}
#root #uc-app .del{flex:none;width:40px;height:40px;border-radius:20px;display:flex;align-items:center;justify-content:center;color:var(--mu)}
#uc-app .del .ic{width:17px;height:17px}
#uc-app .bn{display:flex;align-items:center;gap:10px;margin:-2px 0 8px;padding:7px 7px 7px 12px;border-radius:14px;background:var(--yel-soft);font-size:13px}
#uc-app .bn span{flex:1;min-width:0}
#root #uc-app .bn button{flex:none;height:32px;padding:0 13px;border-radius:16px;background:var(--sf);font-weight:750;font-size:13px}
#uc-app .empty{padding:6px 2px 4px;font-size:14px;color:var(--mu);line-height:1.45;display:flex;align-items:center;gap:12px}
#uc-app .empty .pi{flex:none;width:38px;height:38px;border-radius:12px;border:1.5px dashed var(--hair);display:flex;align-items:center;justify-content:center}
#uc-app .err{display:flex;align-items:center;gap:10px;padding:8px 2px;font-size:14px;color:var(--mu)}
#uc-app .err span{flex:1}
#root #uc-app .err button{height:36px;padding:0 14px;border-radius:18px;background:var(--sf2);color:var(--tx);font-weight:750}
#uc-app .sk{height:46px;margin:6px 0;border-radius:12px;background:linear-gradient(90deg,var(--sf2) 0%,var(--bg) 50%,var(--sf2) 100%);background-size:200% 100%;animation:uc-sh 1.2s linear infinite}
#uc-app .foot{margin:14px 4px 0;font-size:11.5px;color:var(--mu);line-height:1.45;text-align:center}
/* sheet */
#root #uc-app .layer{position:absolute;inset:0;z-index:20;max-width:none!important;max-height:none!important}
#uc-app .layer .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .28s}
#uc-app .layer.on .scrim{opacity:1}
#root #uc-app .sheet{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:84%!important;display:flex;flex-direction:column;overflow:hidden;border-radius:24px 24px 0 0;background:var(--sf);transform:translateY(105%);transition:transform .32s cubic-bezier(.2,.8,.2,1);box-shadow:0 -10px 40px rgba(0,0,0,.2)}
#root #uc-app .layer.on .sheet{transform:translateY(0)}
#uc-app .grip{display:flex;justify-content:center;padding:9px 0 4px;touch-action:none}
#uc-app .grip i{width:38px;height:5px;border-radius:3px;background:var(--hair)}
#uc-app .sh-hd{display:flex;align-items:center;gap:8px;padding:2px 16px 8px;touch-action:none}
#uc-app .sh-hd h3{flex:1;margin:0;font-size:19px;font-weight:800}
#uc-app .sh-hd small{display:block;font-size:12.5px;color:var(--mu);font-weight:600;margin-top:2px}
#root #uc-app .iconbtn{width:40px;height:40px;border-radius:20px;display:flex;align-items:center;justify-content:center;background:var(--sf2)}
#uc-app .sh-bd{overflow-y:auto;overscroll-behavior:contain;padding:0 10px max(18px,env(safe-area-inset-bottom))}
#root #uc-app .u-row{display:flex;align-items:center;gap:12px;width:100%;height:52px;padding:0 10px;border-radius:14px;text-align:left;font-size:15px}
#root #uc-app .u-row.on{background:var(--yel-soft)}
#uc-app .u-row .sy{flex:none;min-width:52px;font-weight:850}
#uc-app .u-row .nm{flex:1;min-width:0;color:var(--mu);overflow:hidden;text-overflow:ellipsis}
#uc-app .u-row .vv{flex:none;font-weight:700;font-size:14px;max-width:45%!important;overflow:hidden;text-overflow:ellipsis}
#uc-app .u-row .ic{width:18px;height:18px;color:var(--yel-ink)}
#uc-app .u-row .ck{width:18px;flex:none}
/* toast */
#root #uc-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:48px;border-radius:22px;background:var(--toast);color:#fff;font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #uc-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#uc-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:4px}
#root #uc-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:var(--yel);font-weight:750}
#uc-app .toast.noact{padding-right:16px}
#uc-app .toast.noact button{display:none}
/* compact card */
#root #uc-app.compact .scroll{padding:10px 12px 12px}
#root #uc-app.compact :is(.hd,.rail,.card,.foot,.sub,.hbtn){display:none}
#root #uc-app.compact .hero{border-radius:20px}
#root #uc-app.compact .blk{padding:10px 14px 0}
#root #uc-app.compact .hin,#root #uc-app.compact .out{height:46px;min-height:46px}
#root #uc-app.compact .hin{font-size:36px!important}
#root #uc-app.compact .ov{font-size:36px;line-height:46px}
#root #uc-app.compact .mid{margin:0 14px;height:18px}
#root #uc-app.compact .blk.to{padding-bottom:8px}
#root #uc-app.compact .tape,#root #uc-app.compact .tape canvas{height:56px}
@keyframes uc-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes uc-sh{to{background-position:-200% 0}}
@keyframes uc-pop{0%{opacity:.35;transform:translateY(6px)}100%{opacity:1;transform:none}}
@keyframes uc-bump{0%{transform:scale(1)}40%{transform:scale(1.22)}100%{transform:scale(1)}}
@media (prefers-reduced-motion: reduce){#uc-app *,#uc-app *::before{animation:none!important;transition:none!important}}
</style>
<div class="scroll">
  <div class="hd"><div class="t"><h1><i></i>Convert</h1><p class="hd-sub"></p></div><button class="prec" data-act="prec" aria-pressed="false"><i></i>Precise</button></div>
  <div class="rail" role="tablist" aria-label="Unit families">${CATS.map((c) => `<button class="cat" role="tab" data-cat="${c.id}">${ic(I[c.id])}${c.label}</button>`).join('')}</div>
  <section class="hero" aria-label="Conversion">
    <div class="blk from">
      <div class="bl-top"><span class="lab">From</span><button class="ubtn" data-pick="from" aria-label="Change the unit to convert from"></button><span class="sp"></span></div>
      <input id="uc-in" class="hin" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" spellcheck="false" placeholder="0" aria-label="Value to convert">
    </div>
    <div class="mid"><button class="swap" data-act="swap" aria-label="Swap units">${ic(I.swap)}</button></div>
    <div class="blk to">
      <div class="bl-top"><span class="lab">To</span><button class="ubtn" data-pick="to" aria-label="Change the unit to convert to"></button><span class="sp"></span><button class="hbtn" data-act="copy" aria-label="Copy result">${ic(I.copy)}</button><button class="hbtn" data-act="pin" aria-label="Pin this conversion">${ic(I.pin)}</button></div>
      <div class="out" aria-live="polite"><span class="ov"></span><span class="ou"></span></div>
    </div>
    <div class="sub"></div>
    <div class="tape" role="slider" tabindex="0" aria-label="Ruler: drag, or use the arrow keys, to change the value"><canvas></canvas></div>
  </section>
  <section class="card extra"></section>
  <section class="card qcard"><div class="c-hd"><h2>Quick picks</h2></div><div class="qps"></div></section>
  <section class="card ecard"><div class="c-hd"><h2>In every unit</h2><small class="e-sm"></small></div><div class="every"></div></section>
  <section class="card pcard"><div class="c-hd"><h2>Pinned</h2><small class="p-sm"></small></div><div class="pins"><div class="sk"></div><div class="sk"></div></div></section>
  <p class="foot">Calculated on your device. Kitchen densities and “for scale” sizes are typical averages.</p>
</div>
<div class="toast noact" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  const $ = (s) => app.querySelector(s)
  const $$ = (s) => [...app.querySelectorAll(s)]
  applyVars()

  const inEl = $('#uc-in'), ovEl = $('.ov'), ouEl = $('.ou'), subEl = $('.sub'), hero = $('.hero')
  const tape = $('.tape'), cvs = $('.tape canvas')
  const hasStore = !!(ctx.store && typeof ctx.store.list === 'function')

  // ───────────────────────── hero ─────────────────────────
  // size by length first, then shrink until the text really fits (long results never clip)
  const sizeCls = (el, len) => {
    el.classList.toggle('m', len > 9 && len <= 12); el.classList.toggle('s', len > 12)
    el.style.removeProperty('font-size')
    if (!el.clientWidth || el.scrollWidth <= el.clientWidth + 1) return
    let fs = parseFloat(getComputedStyle(el).fontSize) || 28
    while (fs > 18 && el.scrollWidth > el.clientWidth + 1) { fs -= 2; el.style.setProperty('font-size', fs + 'px', 'important') }
  }
  function result() {
    const c = cur()
    if (inputBad) return NaN
    return conv(cat, inputEmpty ? 0 : c.v, c.from, c.to, ing)
  }
  function unitBtn(u) { return `<b>${esc(u.sym)}</b><span>${esc(u.name)}</span>${ic(I.chev)}` }
  function paintUnits() {
    const c = cur()
    $('[data-pick=from]').innerHTML = unitBtn(unitOf(cat, c.from))
    $('[data-pick=to]').innerHTML = unitBtn(unitOf(cat, c.to))
  }
  const plural = (u, v) => (u.pl && Math.abs(v) !== 1 ? u.pl : u.sym)
  function paintOut(pop) {
    const c = cur(), uf = unitOf(cat, c.from), ut = unitOf(cat, c.to)
    const r = result()
    const t = inputBad ? 'Not a number' : fmtq(r, cat)
    ovEl.textContent = t
    ovEl.classList.toggle('bad', inputBad)
    sizeCls(ovEl, t.length + ut.sym.length / 2)
    ouEl.textContent = inputBad ? '' : plural(ut, r)
    if (pop && !reduced) { ovEl.classList.remove('pop'); void ovEl.offsetWidth; ovEl.classList.add('pop') }
    // sub line: compound / fraction / rate
    const bits = []
    const v = inputEmpty ? 0 : c.v
    if (!inputBad) {
      if (uf.min !== undefined && v < uf.min - 1e-9) bits.push(`<span class="warn">Below absolute zero</span>`)
      else if (cat !== 'temp' && v < 0) bits.push(`<span class="warn">Negative ${esc(CAT[cat].label.toLowerCase())}</span>`)
      const ex = extraLine(r, ut)
      if (ex) bits.push(ex)
      bits.push(rateLine(uf, ut))
    } else bits.push('Try 5, 1 1/2, ¾ or 2.5k')
    subEl.innerHTML = bits.map((b) => `<span>${b}</span>`).join('')
    tape.setAttribute('aria-valuetext', inputBad ? 'Not a number' : `${fmt(v)} ${uf.sym}`)
    const pinned = !!findPin()
    const pb = $('[data-act=pin]')
    pb.classList.toggle('on', pinned)
    pb.setAttribute('aria-label', pinned ? 'Unpin this conversion' : 'Pin this conversion')
  }
  function extraLine(r, ut) {
    if (!Number.isFinite(r) || r <= 0) return ''
    if (cat === 'length' && (ut.id === 'ft' || ut.id === 'in')) {
      const inch = ut.id === 'ft' ? r * 12 : r
      if (inch >= 12 && inch < 1200) {
        let ft = Math.floor(inch / 12), rem = inch - ft * 12
        let fr = fracText(rem, 0.5, true) ?? (Math.round(rem * 8) / 8).toString()
        if (fr === '12') { ft += 1; fr = '0' }
        return `≈ <b>${ft} ft ${fr || '0'} in</b>`
      }
      if (ut.id === 'in' && inch < 12) { const f = fracText(inch, 0.5, true); if (f && f !== fmt(inch)) return `≈ <b>${f} in</b>` }
    }
    if ((cat === 'weight' || cat === 'cooking') && (ut.id === 'lb' || ut.id === 'oz')) {
      const oz = ut.id === 'lb' ? r * 16 : r
      if (oz >= 16 && oz < 16000) {
        let lb = Math.floor(oz / 16), rem = Math.round((oz - lb * 16) * 10) / 10
        if (rem >= 16) { lb += 1; rem = 0 }
        return `≈ <b>${nfx({ maximumFractionDigits: 0 }).format(lb)} lb ${nfx({ maximumFractionDigits: 1 }).format(rem)} oz</b>`
      }
    }
    if (ut.frac) {
      const f = fracText(r)
      if (f && f !== fmtq(r, cat)) return `≈ <b>${f} ${esc(plural(ut, r >= 1.0625 || r < 0.9375 ? 2 : 1))}</b>`
    }
    return ''
  }
  function rateLine(uf, ut) {
    if (uf.id === ut.id) return 'Same unit'
    if (cat === 'temp') {
      const F = {
        CF: '°F = °C × 9⁄5 + 32', FC: '°C = (°F − 32) × 5⁄9', CK: 'K = °C + 273.15', KC: '°C = K − 273.15',
        FK: 'K = (°F − 32) × 5⁄9 + 273.15', KF: '°F = (K − 273.15) × 9⁄5 + 32'
      }
      return F[uf.id + ut.id]
    }
    const one = conv(cat, 1, uf.id, ut.id, ing)
    let s = `1 ${esc(uf.sym)} = ${fmtq(one, cat)} ${esc(ut.sym)}`
    if (cat === 'cooking' && (uf.k !== ut.k)) s += ` · ${esc(ING[ing].long || ING[ing].name.toLowerCase())}`
    return s
  }
  function paintInput() {
    const c = cur()
    inEl.value = fmtIn(c.v)
    inputBad = false; inputEmpty = false
    sizeCls(inEl, inEl.value.length)
  }

  // ───────────────────────── ruler / tape ─────────────────────────
  const PX = 10 // css px per minor tick
  let cw = 0, ch = 66, dpr = 1
  let tapeUsed = false
  let hold = null // { s } while dragging / flinging: keeps the tick step steady
  function stepFor(v) {
    const a = Math.abs(v)
    if (cat === 'temp') return a < 1000 ? 1 : 10
    if (a < 1e-9) return 0.1
    let e = Math.floor(Math.log10(a)) - 1
    if (a >= 10 && a / 10 ** (e + 1) < 2) e -= 1 // 100 → 1 per tick, not 10
    return 10 ** clamp(e, -4, 14)
  }
  const snap = (v, s) => Number((Math.round(v / s) * s).toFixed(Math.max(0, decs(s))))
  function sizeRuler() {
    dpr = Math.min(3, window.devicePixelRatio || 1)
    cw = Math.round(tape.clientWidth || 0)
    ch = Math.round(tape.clientHeight || 66)
    if (!cw) return false
    cvs.width = cw * dpr; cvs.height = ch * dpr
    return true
  }
  const tickLabel = (x) => {
    const a = Math.abs(x)
    if (a >= 1e6) return nfx({ notation: 'compact', maximumFractionDigits: 1 }).format(x)
    return nfx({ maximumFractionDigits: 4 }).format(x)
  }
  function drawRuler() {
    if (!cw && !sizeRuler()) return
    const g = cvs.getContext('2d')
    if (!g) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, cw, ch)
    const c = cur()
    const v = inputBad || inputEmpty ? 0 : c.v
    const s = hold ? hold.s : stepFor(v)
    const min = minOf(cat, c.from)
    const mid = cw / 2
    const half = Math.ceil(mid / PX) + 2
    const k0 = Math.round(v / s)
    const off = (v / s - k0) * PX
    g.font = '700 11px -apple-system,BlinkMacSystemFont,system-ui,sans-serif'
    g.textAlign = 'center'
    g.textBaseline = 'alphabetic'
    for (let i = -half; i <= half; i++) {
      const k = k0 + i
      const val = k * s
      if (val < min - s * 1e-6) continue
      const x = mid + i * PX - off
      if (x < -20 || x > cw + 20) continue
      const d = Math.abs(x - mid) / mid
      const alpha = clamp(1 - d * d * 0.85, 0.08, 1)
      const major = k % 10 === 0, half5 = k % 5 === 0
      const h = major ? 24 : half5 ? 15 : 9
      g.globalAlpha = alpha * (major ? 0.95 : 0.6)
      g.fillStyle = P.tick
      g.fillRect(Math.round(x * dpr) / dpr - 0.75, 0, major ? 1.6 : 1.1, h)
      if (major) {
        g.globalAlpha = alpha * 0.9
        const lab = tickLabel(Number(val.toPrecision(12)))
        // tape-measure style: every 10th major in red
        g.fillStyle = (k % 100 === 0 && k !== 0) ? P.red : P.tick
        g.fillText(lab, x, 40)
      }
    }
    // red index mark
    g.globalAlpha = 1
    g.fillStyle = P.red
    g.fillRect(mid - 1, 0, 2, 27)
    g.beginPath(); g.moveTo(mid - 7, 0); g.lineTo(mid + 7, 0); g.lineTo(mid, 8); g.closePath(); g.fill()
    // step legend (not on the compact card: no room under the labels)
    if (compact) { g.globalAlpha = 1; return }
    g.globalAlpha = 0.6
    g.fillStyle = P.tick
    g.font = '650 10px -apple-system,BlinkMacSystemFont,system-ui,sans-serif'
    g.textAlign = 'left'
    g.fillText(`${tapeUsed ? '' : 'Drag the tape · '}${tickLabel(s)} ${unitOf(cat, c.from).sym} per tick`, 12, ch - 7)
    g.globalAlpha = 1
  }

  // one rAF loop: only the tape's fling. Idle (raf = 0) whenever nothing moves.
  let raf = 0, fling = null, lastT = 0
  function kick() { if (!raf && !ctx.paused && alive) { lastT = 0; raf = requestAnimationFrame(loop) } }
  function loop(t) {
    let moving = false
    if (fling && !ctx.paused) {
      const dt = lastT ? Math.min(48, t - lastT) : 16
      lastT = t
      const dx = fling.vel * dt
      fling.vel *= Math.pow(0.93, dt / 16)
      setRaw(cur().v - (dx / PX) * hold.s, false)
      if (Math.abs(fling.vel) < 0.02 || fling.hitMin) endFling()
      else moving = true
    }
    raf = moving ? requestAnimationFrame(loop) : 0
  }
  function endFling() {
    fling = null
    if (hold) { const c = cur(); c.v = snap(c.v, hold.s); hold = null }
    paintInput(); refreshValue(false); persist()
  }
  // set the value from the tape (snapped to the held step), clamped at the unit's minimum
  function setRaw(nv, snapIt = true) {
    const c = cur()
    const min = minOf(cat, c.from)
    if (nv < min) { nv = min; if (fling) fling.hitMin = true }
    c.v = snapIt && hold ? snap(nv, hold.s) : nv
    inputBad = false; inputEmpty = false
    inEl.value = fmtIn(hold ? snap(c.v, hold.s) : c.v)
    sizeCls(inEl, inEl.value.length)
    refreshValue(false)
  }
  let drag = null
  tape.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return
    if (fling) { fling = null }
    const c = cur()
    if (inputBad || inputEmpty) { c.v = 0; inputBad = false; inputEmpty = false }
    hold = { s: hold ? hold.s : stepFor(c.v) }
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, v0: c.v, lx: e.clientX, lt: performance.now(), vel: 0, on: false }
    try { inEl.blur() } catch {}
  })
  tape.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0
    if (!drag.on) {
      if (Math.abs(dx) < 6) { if (Math.abs(dy) > 10) { drag = null; hold = null } return }
      drag.on = true
      try { tape.setPointerCapture(e.pointerId) } catch {}
      tapeUsed = true
    }
    const now = performance.now()
    const dt = Math.max(1, now - drag.lt)
    drag.vel = drag.vel * 0.6 + ((e.clientX - drag.lx) / dt) * 0.4
    drag.lx = e.clientX; drag.lt = now
    setRaw(drag.v0 - (dx / PX) * hold.s)
  })
  const dragEnd = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return
    const d = drag
    drag = null
    if (!d.on) { hold = null; return }
    if (!reduced && Math.abs(d.vel) > 0.35 && performance.now() - d.lt < 80) { fling = { vel: clamp(d.vel, -4, 4) }; kick() }
    else { const c = cur(); c.v = snap(c.v, hold.s); hold = null; paintInput(); refreshValue(false); persist() }
  }
  tape.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const c = cur(), v = inputBad || inputEmpty ? 0 : c.v, s = stepFor(v) * (e.shiftKey ? 10 : 1)
    c.v = Math.max(minOf(cat, c.from), snap(v + d * s, s))
    tapeUsed = true
    paintInput(); refreshValue(false); persist()
  })
  tape.addEventListener('pointerup', dragEnd)
  tape.addEventListener('pointercancel', dragEnd)

  // ───────────────────────── side cards ─────────────────────────
  const fmtX = (x) => x < 0.01 ? '<0.01' : x < 1 ? nfx({ maximumSignificantDigits: 2 }).format(x) : x < 10 ? nfx({ maximumFractionDigits: 1 }).format(x) : x < 1e4 ? nfx({ maximumFractionDigits: 0 }).format(x) : nfx({ notation: 'compact', maximumFractionDigits: 1 }).format(x)
  function paintExtra() {
    const el = $('.extra')
    const c = cur()
    const v = inputEmpty || inputBad ? 0 : c.v
    if (cat === 'cooking') {
      const g = ING[ing]
      if (el.dataset.kind !== 'cooking') {
        el.dataset.kind = 'cooking'
        el.innerHTML = `<div class="c-hd"><h2>Ingredient</h2><small class="i-sm"></small></div><div class="ings">${INGS.map((x) => `<button class="ing" data-ing="${x.id}">${esc(x.name)}</button>`).join('')}</div><p class="ing-n"></p>`
      }
      $$('.ing').forEach((b) => b.classList.toggle('on', b.dataset.ing === ing))
      const cupG = 236.5882365 * g.d
      el.querySelector('.i-sm').textContent = `1 cup ≈ ${fmt(cupG, 3)} g`
      el.querySelector('.ing-n').textContent = `Volume ↔ weight uses ${g.long || g.name.toLowerCase()} at ${fmt(g.d, 3)} g/mL. Sifted, packed or brand-specific ingredients vary, so weigh when it matters.`
      return
    }
    if (cat === 'temp') {
      if (el.dataset.kind !== 'temp') {
        el.dataset.kind = 'temp'
        const MK = [[-40, '−40°', '°C = °F', 'dn l'], [0, '0 °C', 'Freezes', 'up'], [37, '37 °C', 'Body', 'dn'], [100, '100 °C', 'Boils', 'up'], [177, '350 °F', 'Bake', 'dn'], [260, '500 °F', 'Pizza', 'up r']]
        el.innerHTML = `<div class="c-hd"><h2>Thermometer</h2><small class="t-sm"></small></div><div class="th"><div class="bar"></div>${MK.map(([c, a, b, cls]) => `<div class="mk ${cls}" style="left:${((c + 40) / 300) * 100}%"><span><b>${a}</b>${b}</span></div>`).join('')}<div class="pinv"></div></div><p class="t-note"></p>`
      }
      const cC = inputBad ? 0 : toBase('temp', unitOf('temp', c.from), v)
      const pos = clamp((cC + 40) / 300, 0, 1)
      el.querySelector('.pinv').style.left = `${pos * 100}%`
      const ot = c.to === 'C' ? (c.from === 'C' ? 'F' : 'K') : 'C'
      const alt = [c.from, c.to, ot].filter((x, i, a) => a.indexOf(x) === i).map((id) => `${fmt(fromBase('temp', unitOf('temp', id), cC), 5)} ${unitOf('temp', id).sym}`)
      el.querySelector('.t-sm').textContent = alt.slice(0, 3).join(' · ')
      el.querySelector('.t-note').innerHTML = `${esc(tempWord(cC))} <span>${cC < -40 || cC > 260 ? '— off this scale' : ''}</span>`
      return
    }
    el.dataset.kind = 'scale'
    const base = inputBad ? 0 : toBase(cat, unitOf(cat, c.from), v)
    const refs = SCALE[cat]
    if (!(base > 0)) { el.innerHTML = `<div class="c-hd"><h2>For scale</h2></div><div class="sc"><div class="w"><b>Enter a value to compare</b><span>We’ll measure it against everyday things.</span></div></div>`; return }
    let ref = refs[0]
    for (const r of refs) if (base >= r[1] * 0.999) ref = r
    const x = base / ref[1]
    const refU = unitOf(cat, c.to)
    const refVal = fromBase(cat, refU, ref[1])
    const full = Math.min(10, Math.max(0, x))
    el.innerHTML = `<div class="c-hd"><h2>For scale</h2></div><div class="sc"><div class="x">${fmtX(x)}<small>×</small></div><div class="w"><b>${esc(ref[0])}</b><span>${esc(ref[0][0].toUpperCase() + ref[0].slice(1))} ≈ ${fmt(refVal, 3)} ${esc(refU.sym)}</span></div></div>${x <= 10 ? `<div class="blocks">${Array.from({ length: 10 }, (_, i) => `<i><b style="width:${clamp(full - i, 0, 1) * 100}%"></b></i>`).join('')}</div>` : ''}`
  }
  function tempWord(c) {
    if (c < -40) return 'Deep freeze'
    if (c < 0) return 'Below freezing'
    if (c < 10) return 'Cold'
    if (c < 20) return 'Cool'
    if (c < 26) return 'Comfortable room temperature'
    if (c < 35) return 'Warm'
    if (c <= 38) return 'Around body temperature'
    if (c < 60) return 'Very hot'
    if (c < 99) return 'Hot water, below boiling'
    if (c < 120) return 'Around boiling'
    if (c < 150) return 'Low oven'
    if (c < 190) return 'Moderate oven'
    if (c < 230) return 'Hot oven'
    return 'Very hot oven'
  }
  function paintQuick() {
    $('.qps').innerHTML = QUICK[cat].map((q, i) => `<button class="qp" data-q="${i}"><i></i>${esc(q[0])}</button>`).join('')
  }
  let everyBuilt = ''
  function paintEvery() {
    const c = cur()
    const host = $('.every')
    const key = cat + '|' + ing
    if (everyBuilt !== key) {
      everyBuilt = key
      let html = '', grp = null
      CAT[cat].units.forEach((u, i) => {
        if (cat === 'cooking' && u.k !== grp) { grp = u.k; html += `<div class="grp">${u.k === 'v' ? 'Volume' : 'Weight'}</div>` }
        html += `<button class="row" data-u="${u.id}" style="animation-delay:${Math.min(i, 10) * 25}ms"><span class="sy">${esc(u.sym)}</span><span class="nm">${esc(u.name)}</span><span class="vv"></span></button>`
      })
      host.innerHTML = html
    }
    const v = inputEmpty ? 0 : c.v
    const b = inputBad ? NaN : toBase(cat, unitOf(cat, c.from), v, ing)
    host.querySelectorAll('.row').forEach((r) => {
      const u = unitOf(cat, r.dataset.u)
      r.querySelector('.vv').textContent = Number.isFinite(b) ? fmtq(fromBase(cat, u, b, ing), cat) : '—'
      r.classList.toggle('to', u.id === c.to)
      r.classList.toggle('from', u.id === c.from && u.id !== c.to)
    })
    $('.e-sm').textContent = 'Tap to convert to'
  }
  function paintHead() {
    $$('.cat').forEach((b) => { const on = b.dataset.cat === cat; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false') })
    const C = CAT[cat]
    $('.hd-sub').textContent = cat === 'cooking' ? `Cooking · ${ING[ing].long || ING[ing].name.toLowerCase()}` : `${C.name || C.label} · ${C.units.length} units`
    const pb = $('[data-act=prec]')
    pb.classList.toggle('on', precise)
    pb.setAttribute('aria-pressed', precise ? 'true' : 'false')
  }
  let everyT = 0
  function refreshValue(pop) {
    paintOut(pop)
    drawRuler()
    cancel(everyT)
    // the list and side card are cheap, but coalesce them while the tape is scrubbing
    if (drag || fling) everyT = later(() => { paintEvery(); paintExtra() }, 60)
    else { paintEvery(); paintExtra() }
  }
  // keep the active family chip visible in the rail (restored state, pins from another family)
  function revealCat() {
    const r = $('.rail'), b = $('.cat.on')
    if (!r || !b || !r.clientWidth) return
    const rr = r.getBoundingClientRect(), br = b.getBoundingClientRect()
    if (br.left < rr.left + 16) r.scrollLeft += br.left - rr.left - 16
    else if (br.right > rr.right - 16) r.scrollLeft += br.right - rr.right + 16
  }
  function refreshAll(pop) {
    paintHead(); paintUnits(); paintInput(); paintQuick(); everyBuilt = ''
    refreshValue(pop)
    paintPins()
  }

  // ───────────────────────── pins ─────────────────────────
  let pins = [] // { id, cat, v, from, to, ing, at, sample }
  let pinsState = hasStore ? 'loading' : 'ready'
  const same = (a, b) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(a) * 1e-9)
  function findPin() {
    const c = cur()
    return pins.find((p) => p.cat === cat && p.from === c.from && p.to === c.to && same(p.v, inputEmpty ? 0 : c.v) && (cat !== 'cooking' || p.ing === ing))
  }
  const strip = (p) => { const o = { cat: p.cat, v: p.v, from: p.from, to: p.to, at: p.at }; if (p.ing) o.ing = p.ing; if (p.sample) o.sample = true; return o }
  const validPin = (k, x) => x && typeof x === 'object' && CAT[x.cat] && unitOf(x.cat, x.from) && unitOf(x.cat, x.to) && Number.isFinite(Number(x.v))
  function pinLine(p) {
    const uf = unitOf(p.cat, p.from), ut = unitOf(p.cat, p.to)
    const r = conv(p.cat, p.v, p.from, p.to, p.ing || 'water')
    return `${esc(fmt(p.v))} ${esc(plural(uf, p.v))} ${ic(I.arrow)} <b>${esc(fmtq(r, p.cat))} ${esc(plural(ut, r))}</b>`
  }
  function paintPins() {
    const host = $('.pins')
    const sm = $('.p-sm')
    if (pinsState === 'loading') { host.innerHTML = '<div class="sk"></div><div class="sk"></div>'; sm.textContent = ''; return }
    if (pinsState === 'error') { host.innerHTML = `<div class="err"><span>Couldn’t load your pins.</span><button data-act="retry">Retry</button></div>`; sm.textContent = ''; return }
    sm.textContent = pins.length ? `${pins.length}` : ''
    if (!pins.length) {
      host.innerHTML = `<div class="empty"><span class="pi">${ic(I.pin)}</span><span>Pin a conversion you use often. It stays here, one tap away.</span></div>`
      return
    }
    const samples = pins.filter((p) => p.sample).length
    host.innerHTML = (samples ? `<div class="bn"><span><span class="tag">Example</span>${samples === pins.length ? 'Sample pins to try.' : 'Includes samples.'}</span><button data-act="clear-ex">Clear</button></div>` : '') +
      pins.map((p, i) => `<div class="pin-row" data-pin="${esc(p.id)}" role="button" tabindex="0" style="animation-delay:${Math.min(i, 8) * 35}ms"><span class="pi">${ic(I[p.cat])}</span><span class="pt"><div>${pinLine(p)}</div><span>${p.sample ? '<span class="tag">Example</span>' : ''}${esc(CAT[p.cat].name || CAT[p.cat].label)}${p.cat === 'cooking' && p.ing ? ' · ' + esc(ING[p.ing]?.name || '') : ''}</span></span><button class="del" data-del="${esc(p.id)}" aria-label="Remove pin">${ic(I.x)}</button></div>`).join('')
  }
  const SEEDS = [
    { cat: 'temp', v: 350, from: 'F', to: 'C' },
    { cat: 'cooking', v: 1, from: 'cup', to: 'g', ing: 'flour' },
    { cat: 'speed', v: 65, from: 'mph', to: 'kmh' }
  ]
  async function loadPins() {
    if (!hasStore) return
    pinsState = 'loading'; paintPins()
    try {
      const list = await ctx.store.list()
      if (!alive) return
      const rows = Array.isArray(list) ? list : []
      const hasMeta = rows.some((r) => r && r.key === 'meta')
      pins = rows.filter((r) => r && typeof r.key === 'string' && r.key.startsWith('pin:') && validPin(r.key, r.value))
        .map((r) => ({ id: r.key.slice(4), ...r.value, v: Number(r.value.v) }))
      if (!hasMeta && !pins.length) {
        const now = Date.now()
        pins = SEEDS.map((s, i) => ({ id: 'ex' + (i + 1), ...s, at: now - i * 1000, sample: true }))
        Promise.all([...pins.map((p) => ctx.store.put('pin:' + p.id, strip(p))), ctx.store.put('meta', { seeded: true })]).catch(() => {})
      } else if (!hasMeta) ctx.store.put('meta', { seeded: true }).catch(() => {})
      pins.sort((a, b) => (b.at || 0) - (a.at || 0))
      pinsState = 'ready'
    } catch { if (!alive) return; pinsState = 'error' }
    paintPins(); paintOut(false)
  }
  async function togglePin() {
    if (inputBad) { toast('Enter a number first'); return }
    const ex = findPin()
    const pb = $('[data-act=pin]')
    if (!reduced) { pb.classList.remove('bump'); void pb.offsetWidth; pb.classList.add('bump') }
    if (ex) { removePin(ex.id); return }
    const c = cur()
    const p = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), cat, v: inputEmpty ? 0 : c.v, from: c.from, to: c.to, at: Date.now() }
    if (cat === 'cooking') p.ing = ing
    pins.unshift(p)
    paintPins(); paintOut(false)
    if (!hasStore) { toast('Pinned'); return }
    try { await ctx.store.put('pin:' + p.id, strip(p)); toast('Pinned') } catch { pins = pins.filter((x) => x !== p); paintPins(); paintOut(false); toast('Couldn’t pin. Try again.') }
  }
  async function removePin(id) {
    const k = pins.findIndex((p) => p.id === id)
    if (k < 0) return
    const rec = pins[k]
    pins.splice(k, 1)
    paintPins(); paintOut(false)
    if (hasStore) { try { await ctx.store.delete('pin:' + id) } catch { pins.splice(k, 0, rec); paintPins(); paintOut(false); toast('Couldn’t remove. Try again.'); return } }
    toast('Pin removed', async () => {
      try { if (hasStore) await ctx.store.put('pin:' + id, strip(rec)); pins.splice(Math.min(k, pins.length), 0, rec); paintPins(); paintOut(false) } catch { toast('Couldn’t restore.') }
    })
  }
  async function clearExamples() {
    const ex = pins.filter((p) => p.sample)
    pins = pins.filter((p) => !p.sample)
    paintPins(); paintOut(false)
    if (hasStore) await Promise.all(ex.map((p) => ctx.store.delete('pin:' + p.id).catch(() => {})))
    toast('Examples cleared', async () => {
      try { if (hasStore) await Promise.all(ex.map((p) => ctx.store.put('pin:' + p.id, strip(p)))); pins = [...ex, ...pins].sort((a, b) => (b.at || 0) - (a.at || 0)); paintPins(); paintOut(false) } catch { toast('Couldn’t restore.') }
    })
  }
  function loadConv(c2, v, from, to, ing2) {
    hold = null; fling = null
    cat = c2
    const c = convs[cat]
    c.v = v; c.from = from; c.to = to && to !== from ? to : pairFor(cat, from)
    if (ing2 && ING[ing2]) ing = ing2
    refreshAll(true)
    revealCat()
    persist()
    try { $('.scroll').scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }) } catch {}
  }

  // ───────────────────────── sheet & toast ─────────────────────────
  let layer = null
  function closeSheet(now) {
    const Lr = layer
    if (!Lr) return
    layer = null
    if (now) { Lr.remove(); return }
    Lr.classList.remove('on')
    later(() => Lr.remove(), 330)
  }
  function openSheet(title, subtitle, body, onClick) {
    closeSheet(true)
    const Lr = document.createElement('div')
    Lr.className = 'layer'
    Lr.innerHTML = `<div class="scrim" data-x></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grip"><i></i></div><div class="sh-hd"><div style="flex:1;min-width:0"><h3>${esc(title)}</h3><small>${esc(subtitle)}</small></div><button class="iconbtn" data-x aria-label="Close">${ic(I.x)}</button></div><div class="sh-bd">${body}</div></div>`
    app.appendChild(Lr)
    layer = Lr
    void Lr.offsetHeight
    Lr.classList.add('on')
    Lr.addEventListener('click', (e) => { if (e.target.closest('[data-x]')) { closeSheet(); return } onClick(e) })
    const sh = Lr.querySelector('.sheet')
    let y0 = null, dy = 0
    const down = (e) => { if (e.target.closest('button')) return; y0 = e.clientY; dy = 0; sh.style.transition = 'none'; try { e.currentTarget.setPointerCapture(e.pointerId) } catch {} }
    const move = (e) => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); sh.style.transform = `translateY(${dy}px)` }
    const up = () => { if (y0 === null) return; y0 = null; sh.style.transition = ''; sh.style.transform = ''; if (dy > 80) closeSheet() }
    for (const h of [Lr.querySelector('.grip'), Lr.querySelector('.sh-hd')]) { h.addEventListener('pointerdown', down); h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up) }
  }
  function unitSheet(side) {
    const c = cur()
    const v = inputEmpty || inputBad ? 0 : c.v
    const b = toBase(cat, unitOf(cat, c.from), v, ing)
    let grp = null, html = ''
    for (const u of CAT[cat].units) {
      if (cat === 'cooking' && u.k !== grp) { grp = u.k; html += `<div class="grp">${u.k === 'v' ? 'Volume' : 'Weight'}</div>` }
      const on = u.id === c[side]
      const val = side === 'to' ? fmtq(fromBase(cat, u, b, ing), cat) : ''
      html += `<button class="u-row${on ? ' on' : ''}" data-unit="${u.id}"><span class="sy">${esc(u.sym)}</span><span class="nm">${esc(u.name)}</span><span class="vv">${esc(val)}</span><span class="ck">${on ? ic(I.check) : ''}</span></button>`
    }
    const sub = side === 'to' ? `${fmt(v)} ${unitOf(cat, c.from).sym} in each unit` : `${CAT[cat].name || CAT[cat].label} · ${CAT[cat].units.length} units`
    openSheet(side === 'from' ? 'Convert from' : 'Convert to', sub, html, (e) => {
      const r = e.target.closest('[data-unit]')
      if (!r) return
      const id = r.dataset.unit
      const other = side === 'from' ? 'to' : 'from'
      if (id === c[other]) c[other] = c[side]
      c[side] = id
      if (side === 'from') { const mn = minOf(cat, id); if (c.v < mn) c.v = mn }
      hold = null
      closeSheet()
      paintUnits(); paintInput(); refreshValue(true); persist()
    })
  }
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    const t = $('.toast')
    t.querySelector('span').textContent = msg
    undoFn = undo || null
    t.classList.toggle('noact', !undo)
    t.classList.add('on')
    cancel(toastT)
    toastT = later(() => { t.classList.remove('on'); undoFn = null }, undo ? 4200 : 2200)
  }
  async function copyResult() {
    const r = result()
    if (!Number.isFinite(r)) { toast('Nothing to copy yet'); return }
    const ut = unitOf(cat, cur().to)
    const txt = `${fmtq(r, cat).replace(/,/g, '')} ${ut.sym}`
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard')
      await navigator.clipboard.writeText(txt)
      toast(`Copied ${txt}`)
    } catch { toast('Copy isn’t available here') }
  }

  // ───────────────────────── events ─────────────────────────
  inEl.addEventListener('input', () => {
    const p = parse(inEl.value)
    const c = cur()
    hold = null; fling = null
    inputEmpty = !!p.empty
    inputBad = !!p.bad || (p.v !== undefined && !Number.isFinite(p.v))
    if (!inputBad && !inputEmpty) c.v = p.v
    sizeCls(inEl, inEl.value.length)
    refreshValue(false)
    persist()
  })
  inEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') inEl.blur() })
  inEl.addEventListener('focus', () => { try { inEl.select() } catch {} })
  inEl.addEventListener('blur', () => { if (!inputBad && !inputEmpty) paintInput() })

  app.addEventListener('click', (e) => {
    const t = e.target
    if (layer && layer.contains(t)) return
    const catB = t.closest('[data-cat]')
    if (catB) {
      if (catB.dataset.cat === cat) return
      cat = catB.dataset.cat; hold = null; fling = null
      refreshAll(true); persist()
      try { catB.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: reduced ? 'auto' : 'smooth' }) } catch {}
      return
    }
    const pick = t.closest('[data-pick]')
    if (pick) { unitSheet(pick.dataset.pick); return }
    const q = t.closest('[data-q]')
    if (q) {
      const [, v, u, g] = QUICK[cat][Number(q.dataset.q)]
      const c = cur()
      const keep = c.to !== u && !(cat === 'cooking' && unitOf(cat, c.to).k === unitOf(cat, u).k)
      loadConv(cat, v, u, keep ? c.to : null, g); return
    }
    const ib = t.closest('[data-ing]')
    if (ib) { ing = ib.dataset.ing; everyBuilt = ''; paintHead(); refreshValue(true); persist(); return }
    const row = t.closest('.row[data-u]')
    if (row) {
      const c = cur(), id = row.dataset.u
      if (id === c.to) return
      if (id === c.from) c.from = c.to
      c.to = id
      paintUnits(); paintInput(); refreshValue(true); persist()
      try { hero.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' }) } catch {}
      return
    }
    const del = t.closest('[data-del]')
    if (del) { removePin(del.dataset.del); return }
    const pr = t.closest('[data-pin]')
    if (pr) { const p = pins.find((x) => x.id === pr.dataset.pin); if (p) loadConv(p.cat, p.v, p.from, p.to, p.ing); return }
    const act = t.closest('[data-act]')?.dataset.act
    if (act === 'swap') {
      const c = cur(), sb = $('.swap')
      const nf = c.to, nt = c.from
      c.from = nf; c.to = nt
      const mn = minOf(cat, c.from); if (c.v < mn) c.v = mn
      hold = null; fling = null
      sb.style.transform = `rotate(${(Number(sb.dataset.r || 0) + 180)}deg)`; sb.dataset.r = String(Number(sb.dataset.r || 0) + 180)
      paintUnits(); paintInput(); refreshValue(true); persist()
    } else if (act === 'pin') togglePin()
    else if (act === 'copy') copyResult()
    else if (act === 'prec') { precise = !precise; paintHead(); paintOut(true); paintEvery(); paintExtra(); persist(); toast(precise ? 'Showing up to 10 significant digits' : 'Showing 6 significant digits') }
    else if (act === 'retry') loadPins()
    else if (act === 'clear-ex') clearExamples()
    else if (act === 'undo') { const f = undoFn; undoFn = null; $('.toast').classList.remove('on'); if (f) f() }
  })
  app.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-pin]')) { e.preventDefault(); e.target.click() }
    if (e.key === 'Escape' && layer) closeSheet()
  })

  // ───────────────────────── layout & lifecycle ─────────────────────────
  let compact = false
  const setCompact = () => {
    const h = root.clientHeight || app.clientHeight
    const c = h > 0 && h < 460
    if (c !== compact) { compact = c; app.classList.toggle('compact', c) }
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { setCompact(); if (sizeRuler()) drawRuler(); paintOut(false); sizeCls(inEl, inEl.value.length) }) : null
  if (ro) { ro.observe(root); ro.observe(tape); cleanups.push(() => ro.disconnect()) }
  setCompact()

  const offTheme = ctx.onThemeChange?.(() => { applyVars(); hero.classList.toggle('dk', dark); drawRuler() })
  if (typeof offTheme === 'function') cleanups.push(offTheme)
  const offPause = ctx.onPause?.(() => { if (raf) { cancelAnimationFrame(raf); raf = 0 } if (fling) endFling() })
  if (typeof offPause === 'function') cleanups.push(offPause)
  const offResume = ctx.onResume?.(() => { drawRuler() })
  if (typeof offResume === 'function') cleanups.push(offResume)
  cleanups.push(() => { if (raf) cancelAnimationFrame(raf); raf = 0 })

  hero.classList.toggle('dk', dark)
  sizeRuler()
  refreshAll(false)
  revealCat()
  await loadPins()
}
