// nexow:mobile-ready
// Color Palette — harmonious palettes generated in OKLCH (perceptual lightness, chroma, hue),
// lock the colors you like and regenerate the rest, tap a band to copy its hex.
// Everything is calculated on the device: no network, no account.
//
// Harmony rules place hues on the wheel (analogous, monochrome, complementary, split,
// triadic, square) and spread lightness from a pale tint to a deep shade; every color is
// gamut-mapped to sRGB by reducing chroma (hue and lightness stay put). Locked colors anchor
// the next generation: their hue becomes the base of the harmony.
//
// STORAGE
//   ctx.store 'palette:<id>' -> { id, name, colors:['#RRGGBB'…], scheme, at }   saved palettes
//   ctx.state { mode, n, colors:[…], locks:[bool…], scheme, hideEx }            the live palette
// Examples in the library are built in (not stored) and can be hidden with one tap.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('cp-host')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const rand = (a, b) => a + Math.random() * (b - a)
  const pickOne = (arr) => arr[Math.floor(Math.random() * arr.length)]

  // ───────────────────────── color science ─────────────────────────
  const parseHex = (h) => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h || '').trim())
    if (!m) return null
    let s = m[1]
    if (s.length === 3) s = s.split('').map((c) => c + c).join('')
    return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16))
  }
  const toHex = (rgb) => '#' + rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase()
  const normHex = (h) => { const r = parseHex(h); return r ? toHex(r) : null }
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
  const delin = (c) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)
  function rgbToOklab([R, G, B]) {
    const r = lin(R), g = lin(G), b = lin(B)
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
  }
  function oklabToLinear([L, a, b]) {
    const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3)
    const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3)
    const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3)
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
  }
  const hexToLch = (hex) => {
    const [L, a, b] = rgbToOklab(parseHex(hex) || [0, 0, 0])
    const C = Math.hypot(a, b)
    let H = (Math.atan2(b, a) * 180) / Math.PI
    if (H < 0) H += 360
    return { L, C, H: C < 0.002 ? 0 : H }
  }
  const lchLinear = (L, C, H) => { const r = (H * Math.PI) / 180; return oklabToLinear([L, C * Math.cos(r), C * Math.sin(r)]) }
  const inGamut = (v) => v.every((x) => x >= -0.0004 && x <= 1.0004)
  // Gamut-map by lowering chroma only (binary search): hue and lightness are what the eye keeps.
  function lchToHex(L, C, H) {
    L = clamp(L, 0, 1); C = Math.max(0, C)
    let v = lchLinear(L, C, H)
    if (!inGamut(v)) {
      let lo = 0, hi = C
      for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (inGamut(lchLinear(L, mid, H))) lo = mid; else hi = mid }
      v = lchLinear(L, lo, H)
    }
    return toHex(v.map((x) => delin(clamp(x, 0, 1))))
  }
  const maxChroma = (L, H) => { let lo = 0, hi = 0.4; for (let i = 0; i < 16; i++) { const m = (lo + hi) / 2; if (inGamut(lchLinear(L, m, H))) lo = m; else hi = m } return lo }
  const lum = (hex) => { const [r, g, b] = (parseHex(hex) || [0, 0, 0]).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
  const INK_D = '#141218', INK_L = '#FFFFFF'
  const inkOn = (hex) => (contrast(hex, INK_D) >= contrast(hex, INK_L) ? INK_D : INK_L)
  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn
    let h = 0
    const l = (mx + mn) / 2
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
    if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
    h = Math.round(h * 60); if (h < 0) h += 360
    return [h, Math.round(s * 100), Math.round(l * 100)]
  }
  const mix = (a, b, t) => { const x = parseHex(a), y = parseHex(b); if (!x || !y) return a; return toHex(x.map((v, i) => v + (y[i] - v) * t)) }

  // ───────────────────────── names (nearest in OKLab) ─────────────────────────
  const NAME_SRC = 'White ffffff|Snow f7f3ee|Ivory fbf8e8|Cream f3e9d2|Linen f6ede1|Seashell f5e6dc|Pearl ece6dd|Bone e6dfcf|Parchment efe3c8|Sand d8c3a5|Beige e3d5b8|Wheat f2dcae|Khaki c3b091|Tan d2b48c|Latte c5a98a|Camel c19a6b|Butterscotch e0a35a|Caramel af6f2e|Bronze a86b32|Copper b87333|Ochre c58b2a|Sienna 9a5233|Rust a2462a|Terracotta c8644a|Clay b66a50|Brick 9c3d2e|Chestnut 7b3f2a|Mocha 8a6a55|Coffee 6f4e37|Cocoa 4b3027|Espresso 3b2a24|Chocolate 5a3220|' +
    'Black 0b0b0d|Onyx 1c1c22|Ink 1f2433|Gunmetal 2c3539|Charcoal 33363d|Graphite 4a4d55|Slate 64748b|Steel 7d8a99|Pewter 9aa0a6|Silver c0c4cc|Fog dfe3e8|Dove d7d2cb|Ash b2b2ad|Stone 8f8a80|Taupe 8b7d70|Mushroom a69a8d|' +
    'Midnight 191d3a|Navy 1d2b53|Sapphire 1f3f9a|Ultramarine 2b3fc2|Indigo 3f3a9e|Cobalt 0047ab|Royal blue 3557d6|Electric blue 2f6bff|Cornflower 6c8fe6|Periwinkle 8e9bea|Azure 2f8ae0|Cerulean 2a8fbd|Ocean 1f6f9f|Marine 0e4a6b|Denim 3b5f8f|Steel blue 4682b4|Sky 7cc0f0|Powder blue b8d8ec|Glacier a9d6e5|Ice e3f2fb|Cyan 22b8d6|' +
    'Petrol 1c5560|Teal 12807e|Lagoon 1aa3a3|Turquoise 36cfc9|Aqua 7fe0dc|Seafoam 8fd1b5|Mint a8e6c9|Jade 00a36c|Emerald 1f9d63|Bottle green 0f4d3a|Forest 23492f|Pine 2e5e45|Fern 4f8a3a|Kelly green 3aa335|Moss 6b7d3a|Olive 7b7b2f|Sage 9caf88|Pistachio b7d38b|Lime a7d93d|Chartreuse c8e13b|' +
    'Lemon f7e463|Canary ffe14d|Butter f6e3a1|Mustard d6a72b|Gold d4a017|Honey e8b04a|Saffron f2a51a|Amber f0a020|Apricot f6b98c|Peach ffcba4|Tangerine f28c28|Orange f07b1f|Pumpkin e4682a|Coral f2785c|Salmon f49a85|Tomato e8503a|Vermilion e2401c|Scarlet d42a2a|Cherry b5162b|Crimson a3132d|Cranberry 9e2a45|Ruby 9b1b3f|Wine 6e1f2f|Burgundy 6b1a2a|Maroon 5e1f24|Oxblood 4f1b1f|' +
    'Blush f4c6c6|Dusty rose c08a8a|Rosewood 8a4a4a|Rose e8879b|Pink f4a7c0|Bubblegum f57fb0|Hot pink e94a8c|Raspberry b0245d|Magenta c4268a|Fuchsia c33fbf|Berry 8a2c5c|Mulberry 74305a|Plum 6d2d5e|Eggplant 3a1f3d|Mauve b48aa8|Lilac c8a8e0|Lavender b9a6e8|Orchid b56ccf|Amethyst 8f5bc2|Violet 7a4bd1|Purple 5e2e91|Grape 4b2b6e'
  const NAMES = NAME_SRC.split('|').map((s) => { const i = s.lastIndexOf(' '); const hex = '#' + s.slice(i + 1); return { name: s.slice(0, i), lab: rgbToOklab(parseHex(hex)) } })
  const nameCache = new Map()
  function nameOf(hex) {
    if (nameCache.has(hex)) return nameCache.get(hex)
    const [L, a, b] = rgbToOklab(parseHex(hex) || [0, 0, 0])
    let best = NAMES[0], bd = Infinity
    for (const n of NAMES) { const d = (n.lab[0] - L) ** 2 * 1.4 + (n.lab[1] - a) ** 2 + (n.lab[2] - b) ** 2; if (d < bd) { bd = d; best = n } }
    nameCache.set(hex, best.name)
    return best.name
  }

  // ───────────────────────── harmony rules ─────────────────────────
  const SCHEMES = [
    { k: 'auto', label: 'Surprise me', short: 'Surprise' },
    { k: 'analogous', label: 'Analogous', short: 'Analogous', desc: 'Neighboring hues, calm and cohesive.', offs: [-36, -18, 0, 18, 36] },
    { k: 'mono', label: 'Monochrome', short: 'Mono', desc: 'One hue from tint to shade.', offs: [0] },
    { k: 'complementary', label: 'Complementary', short: 'Complement', desc: 'Two opposite hues for maximum pop.', offs: [0, 180] },
    { k: 'split', label: 'Split complementary', short: 'Split', desc: 'A base hue and the two beside its opposite.', offs: [0, 150, 210] },
    { k: 'triadic', label: 'Triadic', short: 'Triadic', desc: 'Three hues evenly spaced, 120° apart.', offs: [0, 120, 240] },
    { k: 'square', label: 'Square', short: 'Square', desc: 'Four hues at 90°, bold and balanced.', offs: [0, 90, 180, 270] }
  ]
  const SCH = Object.fromEntries(SCHEMES.map((s) => [s.k, s]))
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }

  function generate(scheme, n, fixed) {
    const k = scheme === 'auto' ? pickOne(['analogous', 'analogous', 'mono', 'complementary', 'split', 'triadic', 'square']) : scheme
    const def = SCH[k]
    const anchorHex = fixed.find(Boolean)
    const anchor = anchorHex ? hexToLch(anchorHex) : null
    const h0 = anchor && anchor.C > 0.025 ? anchor.H : rand(0, 360)
    const cBase = anchor && anchor.C > 0.025 ? clamp(anchor.C, 0.06, 0.2) : rand(0.085, 0.175)
    const spread = k === 'analogous' ? rand(0.7, 1.25) : 1
    // Lightness ladder: pale tint down to a deep shade, jittered so no two runs look alike.
    const hi = rand(0.9, 0.97), lo = rand(0.22, 0.34)
    const Ls = Array.from({ length: n }, (_, i) => clamp(hi - ((hi - lo) * i) / Math.max(1, n - 1) + rand(-0.025, 0.025), 0.12, 0.985))
    // Hue per slot: walk the rule's offsets in a shuffled order so neighbours differ.
    const offs = def.offs.length > 1 ? shuffle(def.offs.slice()) : def.offs
    const neutralEnd = scheme === 'auto' && n >= 4 && Math.random() < 0.45 ? (Math.random() < 0.5 ? 0 : n - 1) : -1
    const out = []
    for (let i = 0; i < n; i++) {
      const L = Ls[i]
      const off = offs[i % offs.length] * spread
      const H = (h0 + off + rand(-7, 7) + 360) % 360
      const edge = Math.sin(Math.PI * clamp((L - 0.08) / 0.92, 0, 1)) // calmer chroma at the extremes
      let C = cBase * (0.35 + 0.75 * edge) * rand(0.85, 1.15)
      if (k === 'mono') C = cBase * (0.25 + 0.9 * edge) * rand(0.8, 1.1)
      if (i === neutralEnd) C = rand(0.006, 0.02)
      out.push(lchToHex(L, C, H))
    }
    return { colors: out.map((c, i) => fixed[i] || c), scheme: k }
  }

  // ───────────────────────── examples (built in, not saved) ─────────────────────────
  const EXAMPLES = [
    { id: 'ex1', name: 'Desert dusk', colors: ['#F6E7D2', '#EFB27A', '#D46A4C', '#8E3B46', '#3B2238'], scheme: 'analogous' },
    { id: 'ex2', name: 'Nordic fjord', colors: ['#EEF3F5', '#A9C6D3', '#4F8BA3', '#1F4E63', '#132A35'], scheme: 'mono' },
    { id: 'ex3', name: 'Citrus pop', colors: ['#FFF4C2', '#FFC93C', '#FF7A45', '#2A9D8F', '#173F45'], scheme: 'split' },
    { id: 'ex4', name: 'Orchid garden', colors: ['#F6EAF7', '#D6A3E0', '#9B5DC7', '#4E8F5A', '#22342A'], scheme: 'complementary' }
  ]

  // ───────────────────────── state ─────────────────────────
  const st0 = ctx.state || {}
  let scheme = SCH[st0.mode] ? st0.mode : 'auto'
  let n = clamp(Math.round(+st0.n || 5), 3, 8)
  let colors = Array.isArray(st0.colors) ? st0.colors.map(normHex).filter(Boolean).slice(0, 8) : []
  let locks = Array.isArray(st0.locks) ? st0.locks.map(Boolean) : []
  let lastScheme = SCH[st0.scheme] ? st0.scheme : 'analogous'
  let hideEx = !!st0.hideEx
  if (colors.length < 3) { const g = generate(scheme, n, []); colors = g.colors; lastScheme = g.scheme; locks = [] }
  n = colors.length
  locks = colors.map((_, i) => !!locks[i])
  const history = []
  let saved = [], libState = 'loading', libErr = ''
  const persist = () => { try { ctx.setState({ mode: scheme, n, colors, locks, scheme: lastScheme, hideEx }) } catch {} }
  persist()

  // ───────────────────────── icons ─────────────────────────
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    unlock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.8"/>',
    tune: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    heart: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    spark: '<path d="M12 3.5l1.9 5.2a2 2 0 0 0 1.2 1.2l5.4 2.1-5.4 2.1a2 2 0 0 0-1.2 1.2L12 20.5l-1.9-5.2a2 2 0 0 0-1.2-1.2L3.5 12l5.4-2.1a2 2 0 0 0 1.2-1.2z"/>',
    swatch: '<rect x="3.5" y="3.5" width="7" height="17" rx="3.5"/><path d="M10.5 9.5l4.3-4.3a2 2 0 0 1 2.8 0l1.2 1.2a2 2 0 0 1 0 2.8L11 17"/><path d="M14 20.5h4.5a2 2 0 0 0 2-2V16a2 2 0 0 0-2-2h-2"/><circle cx="7" cy="16.5" r=".8" fill="currentColor"/>'
  }

  // ───────────────────────── DOM ─────────────────────────
  const app = document.createElement('div')
  app.id = 'cp-root'
  app.innerHTML = `<style>${CSS()}</style>
    <div class="scroll" data-r="scroll">
      <header class="top">
        <div class="brand"><span class="logo" data-r="logo"></span><div><h1>Color Palette</h1><p data-r="sub"></p></div></div>
        <button class="ib" data-act="copyAll" aria-label="Copy all hex codes">${ic(I.copy)}</button>
      </header>
      <section class="hero" data-r="hero" aria-label="Current palette"></section>
      <p class="hint" data-r="hint">Tap a color to copy · swipe the palette for a new one</p>
      <div class="ctrl">
        <div class="chips" data-r="chips" role="radiogroup" aria-label="Harmony">${SCHEMES.map((s) => `<button class="chip" role="radio" data-scheme="${s.k}">${s.k === 'auto' ? ic(I.spark) : ''}<span>${s.short}</span></button>`).join('')}</div>
        <div class="count" aria-label="Number of colors"><button class="st" data-act="minus" aria-label="Fewer colors">${ic(I.minus)}</button><b data-r="cnt"></b><button class="st" data-act="plus" aria-label="More colors">${ic(I.plus)}</button></div>
      </div>
      <section class="card harm" data-r="harm"></section>
      <section class="card" data-r="pairs"></section>
      <section class="card" data-r="export"></section>
      <section class="card" data-r="lib"></section>
      <p class="foot">Colors are generated on this device in OKLCH, then fitted to sRGB. Contrast ratios follow WCAG 2.</p>
    </div>
    <nav class="dock" data-r="dock">
      <button class="dk ib2" data-act="undo" aria-label="Previous palette">${ic(I.undo)}</button>
      <button class="gen" data-act="gen"><span class="gen-dots" data-r="genDots"></span><span>Generate</span></button>
      <button class="dk ib2 fav" data-act="fav" aria-label="Save palette">${ic(I.heart)}</button>
    </nav>
    <div class="scrim" data-r="scrim"></div>
    <div class="sheet" id="cp-sheet" role="dialog" aria-modal="true" aria-label="Color details" data-r="sheet"><div class="grab"></div><div class="sheet-body" data-r="sheetBody"></div></div>
    <div class="toast" data-r="toast" role="status"></div>
    <textarea class="sr" data-r="copybox" tabindex="-1" aria-hidden="true" readonly></textarea>`
  root.replaceChildren(app)
  const R = {}
  for (const el of app.querySelectorAll('[data-r]')) R[el.dataset.r] = el

  // ───────────────────────── theme ─────────────────────────
  function applyVars() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = parseHex(c.background) ? normHex(c.background) : dark ? '#0A0A0A' : '#FFFFFF'
    const tx = parseHex(c.text) ? normHex(c.text) : dark ? '#E5E5E5' : '#171717'
    const v = {
      '--bg': dark ? mix(bg0, '#15131c', 0.4) : mix(bg0, '#f1efea', 0.85),
      '--sf': dark ? mix(bg0, '#ffffff', 0.065) : '#FFFFFF',
      '--sf2': dark ? mix(bg0, '#ffffff', 0.11) : mix('#ffffff', '#3b3448', 0.06),
      '--tx': tx,
      '--mu': mix(tx, dark ? bg0 : '#ffffff', 0.45),
      '--hair': dark ? mix(bg0, tx, 0.13) : mix('#ffffff', tx, 0.09),
      '--ink': dark ? '#F4F1EA' : '#16141B',
      '--ink-tx': dark ? '#16141B' : '#FFFFFF',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(30,24,40,.05), 0 8px 24px rgba(30,24,40,.07)',
      '--chip-shadow': dark ? 'none' : '0 1px 2px rgba(30,24,40,.06), 0 3px 8px rgba(30,24,40,.06)',
      '--border': dark ? `1px solid ${mix(bg0, tx, 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(20,16,28,.36)',
      '--wheel-mid': dark ? '#2a2830' : '#ffffff',
      '--g3': dark ? '#4ade80' : '#15803d',
      '--g2': dark ? '#38bdf8' : '#0369a1',
      '--g1': dark ? '#fbbf24' : '#a16207'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = v['--bg']
    paintAccent()
  }
  // The UI accent is borrowed from the palette itself: its most colorful member, nudged until
  // it reads against the page.
  function paintAccent() {
    const dark = !!ctx.theme?.dark
    const bg = dark ? '#1A1820' : '#FFFFFF'
    let best = colors[0], bc = -1
    for (const h of colors) { const { C } = hexToLch(h); if (C > bc) { bc = C; best = h } }
    let { L, C, H } = hexToLch(best)
    C = Math.max(C, 0.06)
    let hex = lchToHex(L, C, H)
    for (let i = 0; i < 24 && contrast(hex, bg) < 3.4; i++) { L += dark ? 0.03 : -0.03; hex = lchToHex(L, C, H) }
    app.style.setProperty('--ac', hex)
    app.style.setProperty('--ac-soft', mix(dark ? '#1A1820' : '#FFFFFF', hex, dark ? 0.2 : 0.12))
  }

  // compact card (a small home-screen tile): the palette is the widget
  const ro = new ResizeObserver(() => { app.classList.toggle('compact', root.clientHeight > 0 && root.clientHeight < 520) })
  ro.observe(root)
  cleanups.push(() => ro.disconnect())

  // ───────────────────────── hero bands ─────────────────────────
  let copiedIdx = -1, copiedT = 0
  function buildHero() {
    R.hero.style.setProperty('--n', n)
    R.hero.innerHTML = colors.map((_, i) => `<div class="band" data-band="${i}" style="--i:${i}">
        <button class="b-main" data-copy="${i}"><span class="b-hex"></span><span class="b-name"></span></button>
        <button class="b-ic" data-lock="${i}"></button>
        <button class="b-ic" data-edit="${i}" aria-label="Adjust color">${ic(I.tune)}</button>
      </div>`).join('')
    paintHero(false)
  }
  function paintHero(stagger = true) {
    const bands = R.hero.children
    colors.forEach((hex, i) => {
      const b = bands[i]
      if (!b) return
      const ink = inkOn(hex)
      b.style.transitionDelay = stagger && !reduced ? `${i * 34}ms` : '0ms'
      b.style.background = hex
      b.style.color = ink
      b.classList.toggle('locked', locks[i])
      b.classList.toggle('ink-d', ink === INK_D)
      b.querySelector('.b-hex').innerHTML = `<i>#</i>${hex.slice(1)}`
      b.querySelector('.b-name').textContent = copiedIdx === i ? 'Copied' : nameOf(hex)
      b.querySelector('.b-main').setAttribute('aria-label', `${nameOf(hex)} ${hex}, tap to copy`)
      const lk = b.querySelector('[data-lock]')
      lk.innerHTML = ic(locks[i] ? I.lock : I.unlock)
      lk.setAttribute('aria-label', locks[i] ? 'Unlock color' : 'Lock color')
      lk.setAttribute('aria-pressed', String(locks[i]))
    })
  }
  function paintChrome() {
    R.logo.innerHTML = colors.map((h) => `<i style="background:${h}"></i>`).join('')
    R.genDots.innerHTML = colors.slice(0, 5).map((h) => `<i style="background:${h}"></i>`).join('')
    const s = SCH[lastScheme]
    R.sub.textContent = `${scheme === 'auto' ? 'Surprise · ' : ''}${s.label} · ${n} colors`
    for (const b of R.chips.children) { const on = b.dataset.scheme === scheme; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)) }
    app.querySelector('[data-act=undo]').disabled = !history.length
    const fav = app.querySelector('[data-act=fav]')
    const isSaved = !!savedMatch()
    fav.classList.toggle('on', isSaved)
    fav.setAttribute('aria-label', isSaved ? 'Remove from saved' : 'Save palette')
    fav.setAttribute('aria-pressed', String(isSaved))
    R.cnt.textContent = n
    app.querySelector('[data-act=minus]').disabled = n <= 3
    app.querySelector('[data-act=plus]').disabled = n >= 8
    paintAccent()
  }
  function paintAll(stagger = true) {
    if (R.hero.children.length !== n) buildHero(); else paintHero(stagger)
    paintChrome(); paintHarmony(); paintPairs(); paintExport(); paintLib()
  }

  // ───────────────────────── actions ─────────────────────────
  const snapshot = () => ({ colors: colors.slice(), locks: locks.slice(), scheme: lastScheme, n })
  function pushHistory() { history.push(snapshot()); if (history.length > 40) history.shift() }
  function regen() {
    pushHistory()
    const fixed = colors.map((c, i) => (locks[i] ? c : null))
    while (fixed.length < n) fixed.push(null)
    fixed.length = n
    const g = generate(scheme, n, fixed)
    colors = g.colors; lastScheme = g.scheme
    locks = colors.map((_, i) => !!locks[i])
    persist(); paintAll(true)
    const gb = app.querySelector('[data-act=gen]')
    gb.classList.remove('pulse'); void gb.offsetWidth; gb.classList.add('pulse')
  }
  function undoPalette() {
    const s = history.pop()
    if (!s) return
    colors = s.colors; locks = s.locks; lastScheme = s.scheme; n = s.n
    persist(); paintAll(true)
  }
  function setCount(next) {
    next = clamp(next, 3, 8)
    if (next === n) return
    pushHistory()
    if (next < n) {
      // drop unlocked colors first, from the end
      while (colors.length > next) {
        let j = -1
        for (let i = colors.length - 1; i >= 0; i--) if (!locks[i]) { j = i; break }
        if (j < 0) j = colors.length - 1
        colors.splice(j, 1); locks.splice(j, 1)
      }
      n = next
    } else {
      n = next
      const fixed = colors.map((c, i) => (locks[i] ? c : null))
      while (fixed.length < n) fixed.push(null)
      const keep = colors.slice()
      const g = generate(scheme, n, fixed)
      // keep the unlocked colors you had too; only the new slots are fresh
      colors = g.colors.map((c, i) => (i < keep.length ? keep[i] : c)); lastScheme = g.scheme
      locks = colors.map((_, i) => !!locks[i])
      // re-sort unlocked colors light → dark so the new ones sit where they belong
      const free = colors.map((c, i) => (locks[i] ? null : c)).filter(Boolean).sort((a, b) => hexToLch(b).L - hexToLch(a).L)
      colors = colors.map((c, i) => (locks[i] ? c : free.shift()))
    }
    persist(); paintAll(false)
  }
  function toggleLock(i) {
    locks[i] = !locks[i]
    persist(); paintHero(false); paintChrome()
    const b = R.hero.children[i]?.querySelector('[data-lock]')
    if (b && !reduced) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop') }
    try { navigator.vibrate?.(6) } catch {}
  }
  function loadPalette(p) {
    pushHistory()
    colors = p.colors.map(normHex).filter(Boolean).slice(0, 8)
    n = colors.length; locks = colors.map(() => false)
    lastScheme = SCH[p.scheme] ? p.scheme : lastScheme
    persist(); paintAll(true)
    R.scroll.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
    toast(`Loaded “${p.name}”`)
  }

  // ───────────────────────── copy / toast ─────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, withUndo) {
    undoFn = withUndo || null
    R.toast.innerHTML = `<span>${esc(msg)}</span>${withUndo ? '<button data-act="toastUndo">Undo</button>' : ''}`
    R.toast.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => { R.toast.classList.remove('on'); undoFn = null }, withUndo ? 4500 : 1700)
  }
  async function copyText(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await Promise.race([navigator.clipboard.writeText(text), new Promise((_, rj) => setTimeout(() => rj(new Error('timeout')), 1200))])
        return true
      }
    } catch {}
    try {
      const box = R.copybox
      box.value = text; box.focus({ preventScroll: true }); box.select(); box.setSelectionRange(0, text.length)
      const ok = document.execCommand('copy'); box.blur()
      return !!ok
    } catch { return false }
  }
  async function copy(text, label) {
    const ok = await copyText(text)
    try { navigator.vibrate?.(8) } catch {}
    toast(ok ? `Copied ${label}` : `Copy blocked here — ${text.length > 40 ? 'select the code to copy it' : text}`)
    return ok
  }
  async function copyBand(i) {
    const hex = colors[i]
    await copy(hex, hex)
    copiedIdx = i; paintHero(false)
    const b = R.hero.children[i]
    if (b && !reduced) { b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash') }
    clearTimeout(copiedT)
    copiedT = setTimeout(() => { copiedIdx = -1; paintHero(false) }, 1300)
  }

  // ───────────────────────── harmony wheel ─────────────────────────
  let wheelBg = ''
  function wheelGradient() {
    if (wheelBg) return wheelBg
    const stops = []
    for (let h = 0; h <= 360; h += 20) stops.push(`${lchToHex(0.74, Math.min(0.16, maxChroma(0.74, h)), h)} ${h}deg`)
    wheelBg = `conic-gradient(from 0deg, ${stops.join(',')})`
    return wheelBg
  }
  function paintHarmony() {
    const s = SCH[lastScheme]
    const pts = colors.map((h) => { const { C, H } = hexToLch(h); const r = 8 + clamp(C / 0.24, 0, 1) * 40; const a = (H * Math.PI) / 180; return { h, x: 50 + Math.sin(a) * r, y: 50 - Math.cos(a) * r, C } })
    const chroma = pts.filter((p) => p.C > 0.025).sort((a, b) => hexToLch(a.h).H - hexToLch(b.h).H)
    const poly = chroma.length > 2 ? `<polygon points="${chroma.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>` : chroma.length === 2 ? `<polyline points="${chroma.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>` : ''
    const spokes = (s.offs || [0]).map((o) => { const base = chroma[0] ? hexToLch(chroma[0].h).H : 0; const a = ((base + o) * Math.PI) / 180; return `<line x1="50" y1="50" x2="${(50 + Math.sin(a) * 49).toFixed(1)}" y2="${(50 - Math.cos(a) * 49).toFixed(1)}"/>` }).join('')
    const temps = colors.map((h) => hexToLch(h)).filter((x) => x.C > 0.03)
    const warm = temps.filter((x) => x.H < 110 || x.H > 330).length
    const mood = !temps.length ? 'Neutral' : warm / temps.length > 0.66 ? 'Warm' : warm / temps.length < 0.34 ? 'Cool' : 'Balanced'
    const Lr = colors.map((h) => hexToLch(h).L)
    const range = Math.round((Math.max(...Lr) - Math.min(...Lr)) * 100)
    R.harm.innerHTML = `<div class="wheel" style="--wheel:${wheelGradient()}">
        <svg viewBox="0 0 100 100" aria-hidden="true"><g class="spk">${spokes}</g><g class="geo">${poly}</g>${pts.map((p, i) => `<circle class="dot" cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="5.2" fill="${p.h}" style="--d:${i * 40}ms"/>`).join('')}</svg>
      </div>
      <div class="harm-tx">
        <span class="eyebrow">${scheme === 'auto' ? 'Surprise pick' : 'Harmony'}</span>
        <h2>${esc(s.label)}</h2>
        <p>${esc(s.desc)}</p>
        <div class="facts"><span><b>${mood}</b>Temperature</span><span><b>${range}%</b>Light range</span></div>
      </div>`
  }

  // ───────────────────────── contrast pairs ─────────────────────────
  const grade = (r) => (r >= 7 ? ['AAA', 'g3'] : r >= 4.5 ? ['AA', 'g2'] : r >= 3 ? ['Large text', 'g1'] : ['Decorative', 'g0'])
  const rf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  function paintPairs() {
    const pairs = []
    for (let i = 0; i < colors.length; i++) for (let j = i + 1; j < colors.length; j++) pairs.push({ bg: colors[i], fg: colors[j], r: contrast(colors[i], colors[j]) })
    pairs.sort((a, b) => b.r - a.r)
    // prefer variety: do not reuse the same background twice in the top list
    const top = [], used = new Set()
    for (const p of pairs) {
      const [bg, fg] = lum(p.bg) < lum(p.fg) ? [p.bg, p.fg] : [p.fg, p.bg]
      if (used.has(bg + fg) || top.some((t) => t.bg === bg)) continue
      used.add(bg + fg); top.push({ bg, fg, r: p.r })
      if (top.length === 3) break
    }
    const passing = pairs.filter((p) => p.r >= 4.5).length
    R.pairs.innerHTML = `<div class="ch"><h2>Text pairs</h2><span class="meta">${passing} of ${pairs.length} pass AA</span></div>
      <div class="pairs">${top.map((p, k) => { const [g, cls] = grade(p.r); return `<button class="pair" data-pair="${p.fg}|${p.bg}" style="--d:${k * 50}ms">
          <span class="pair-sw" style="background:${p.bg};color:${p.fg}"><b>Aa</b><small>The quick fox</small></span>
          <span class="pair-tx"><b>${rf.format(p.r)}:1</b><em class="${cls}">${g}</em></span>
          <span class="pair-hex">${p.fg.slice(1)} on ${p.bg.slice(1)}</span>
        </button>` }).join('')}</div>`
  }

  // ───────────────────────── export ─────────────────────────
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  function tokenNames() {
    const seen = {}
    return colors.map((h) => { const b = slug(nameOf(h)); seen[b] = (seen[b] || 0) + 1; return seen[b] > 1 ? `${b}-${seen[b]}` : b })
  }
  const FORMATS = [
    { k: 'hex', label: 'HEX list', make: () => colors.join(', ') },
    { k: 'css', label: 'CSS variables', make: () => `:root {\n${tokenNames().map((t, i) => `  --${t}: ${colors[i]};`).join('\n')}\n}` },
    { k: 'tw', label: 'Tailwind colors', make: () => `colors: {\n${tokenNames().map((t, i) => `  '${t}': '${colors[i]}',`).join('\n')}\n}` },
    { k: 'json', label: 'JSON array', make: () => JSON.stringify(colors) }
  ]
  function paintExport() {
    R.export.innerHTML = `<div class="ch"><h2>Export</h2></div>
      <div class="fmts">${FORMATS.map((f) => `<button class="fmt" data-fmt="${f.k}"><span class="fmt-tx"><b>${f.label}</b><code>${esc(f.make().replace(/\s+/g, ' '))}</code></span><span class="fmt-c">${ic(I.copy)}</span></button>`).join('')}</div>`
  }

  // ───────────────────────── library ─────────────────────────
  const sameColors = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
  const savedMatch = () => saved.find((p) => sameColors(p.colors, colors))
  const df = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const strip = (cs) => `<span class="strip">${cs.map((h) => `<i style="background:${h}"></i>`).join('')}</span>`
  function libRow(p, ex, k) {
    return `<div class="lib-row" style="--d:${k * 45}ms">
      <button class="lib-main" data-load="${esc(p.id)}">${strip(p.colors)}<span class="lib-tx"><b>${esc(p.name)}${ex ? '<em>Example</em>' : ''}</b><small>${ex ? `${p.colors.length} colors · ${esc(SCH[p.scheme]?.short || 'Custom')}` : `${esc(SCH[p.scheme]?.short || 'Custom')} · ${df.format(new Date(p.at || Date.now()))}`}</small></span></button>
      ${ex ? '' : `<button class="ib x" data-del="${esc(p.id)}" aria-label="Delete ${esc(p.name)}">${ic(I.x)}</button>`}
    </div>`
  }
  function paintLib() {
    let body = ''
    if (libState === 'loading') body = '<div class="sk"></div><div class="sk"></div>'
    else if (libState === 'error') body = `<div class="err"><p>Couldn’t load your saved palettes. ${esc(libErr)}</p><button class="pill" data-act="retry">Retry</button></div>`
    else {
      const list = saved.slice().sort((a, b) => (b.at || 0) - (a.at || 0))
      body = list.map((p, k) => libRow(p, false, k)).join('')
      if (!list.length) body += `<p class="empty">Tap ${ic(I.heart, 'inl')} to keep a palette here. It syncs with your account.</p>`
      if (!hideEx) body += `<div class="ex-h"><span>Examples</span><button class="lnk" data-act="hideEx">Hide</button></div>` + EXAMPLES.map((p, k) => libRow(p, true, k + list.length)).join('')
      else if (!list.length) body += '<button class="lnk solo" data-act="showEx">Show examples</button>'
    }
    R.lib.innerHTML = `<div class="ch"><h2>Saved</h2>${saved.length ? `<span class="meta">${saved.length}</span>` : ''}</div>${body}`
  }
  async function loadLib() {
    libState = 'loading'; paintLib()
    try {
      const rows = await ctx.store.list()
      saved = (rows || []).filter((r) => typeof r?.key === 'string' && r.key.startsWith('palette:') && r.value && Array.isArray(r.value.colors))
        .map((r) => ({ id: r.value.id || r.key.slice(8), name: String(r.value.name || 'Untitled').slice(0, 60), colors: r.value.colors.map(normHex).filter(Boolean).slice(0, 8), scheme: r.value.scheme, at: +r.value.at || 0 }))
        .filter((p) => p.colors.length >= 2)
      libState = 'ready'
    } catch (e) {
      libState = 'error'; libErr = e?.message || 'Check your connection.'
    }
    paintLib(); paintChrome()
  }
  const autoName = (cs) => {
    const a = nameOf(cs[Math.min(1, cs.length - 1)]), b = nameOf(cs[cs.length - 2] || cs[cs.length - 1])
    return a === b ? `${a} study` : `${a} & ${b}`
  }
  async function toggleSave() {
    const hit = savedMatch()
    if (hit) { await removeSaved(hit.id); return }
    const p = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: autoName(colors), colors: colors.slice(), scheme: lastScheme, at: Date.now() }
    saved.push(p); paintLib(); paintChrome()
    const fav = app.querySelector('[data-act=fav]')
    if (!reduced) { fav.classList.remove('burst'); void fav.offsetWidth; fav.classList.add('burst') }
    try {
      await ctx.store.put('palette:' + p.id, p)
      toast(`Saved “${p.name}”`)
    } catch (e) {
      saved = saved.filter((x) => x.id !== p.id); paintLib(); paintChrome()
      toast('Couldn’t save — ' + (e?.message || 'try again'))
    }
  }
  async function removeSaved(id) {
    const p = saved.find((x) => x.id === id)
    if (!p) return
    saved = saved.filter((x) => x.id !== id); paintLib(); paintChrome()
    try {
      await ctx.store.delete('palette:' + id)
      toast(`Removed “${p.name}”`, async () => {
        saved.push(p); paintLib(); paintChrome()
        try { await ctx.store.put('palette:' + p.id, p) } catch { saved = saved.filter((x) => x.id !== p.id); paintLib(); paintChrome(); toast('Couldn’t restore it') }
      })
    } catch (e) {
      saved.push(p); paintLib(); paintChrome()
      toast('Couldn’t delete — ' + (e?.message || 'try again'))
    }
  }

  // ───────────────────────── color sheet ─────────────────────────
  let sheetIdx = -1, sheetLch = null, sheetDirty = false
  function openColor(i) {
    sheetIdx = i
    sheetLch = hexToLch(colors[i])
    sheetDirty = false
    R.sheetBody.innerHTML = `<div class="sw-big" data-r2="big"><div class="sw-tx"><b data-r2="bhex"></b><span data-r2="bname"></span></div><button class="b-ic big-lock" data-act="sheetLock"></button></div>
      <div class="vals" data-r2="vals"></div>
      <div class="lbl">Adjust <small>edited colors lock automatically</small></div>
      <label class="sl"><span>Lightness</span><input type="range" min="0" max="100" step="0.5" data-sl="L" aria-label="Lightness"><output data-out="L"></output></label>
      <label class="sl"><span>Chroma</span><input type="range" min="0" max="37" step="0.25" data-sl="C" aria-label="Chroma"><output data-out="C"></output></label>
      <label class="sl"><span>Hue</span><input type="range" min="0" max="360" step="1" data-sl="H" aria-label="Hue"><output data-out="H"></output></label>
      <div class="lbl">Tints &amp; shades</div>
      <div class="tints" data-r2="tints"></div>
      <label class="hexin"><span>#</span><input data-r2="hexin" maxlength="7" inputmode="text" autocapitalize="characters" autocomplete="off" spellcheck="false" enterkeyhint="done" aria-label="Hex code"><button class="pill" data-act="applyHex">Set</button></label>
      <div class="sheet-acts"><button class="pill solid" data-act="close">Done</button></div>`
    paintSheet(true)
    app.classList.add('sheet-on')
    R.sheet.style.transform = ''
  }
  const q2 = (k) => R.sheetBody.querySelector(`[data-r2="${k}"]`)
  function paintSheet(full) {
    if (sheetIdx < 0) return
    const hex = colors[sheetIdx], ink = inkOn(hex)
    const big = q2('big')
    big.style.background = hex; big.style.color = ink
    q2('bhex').textContent = hex
    q2('bname').textContent = nameOf(hex)
    const lk = R.sheetBody.querySelector('[data-act=sheetLock]')
    lk.innerHTML = ic(locks[sheetIdx] ? I.lock : I.unlock)
    lk.setAttribute('aria-label', locks[sheetIdx] ? 'Unlock color' : 'Lock color')
    const rgb = parseHex(hex), [h, s, l] = rgbToHsl(rgb), lc = hexToLch(hex)
    const vals = [['HEX', hex], ['RGB', `rgb(${rgb.join(', ')})`], ['HSL', `hsl(${h} ${s}% ${l}%)`], ['OKLCH', `oklch(${(lc.L * 100).toFixed(1)}% ${lc.C.toFixed(3)} ${Math.round(lc.H)})`]]
    q2('vals').innerHTML = vals.map(([k, v]) => `<button class="val" data-val="${esc(v)}"><small>${k}</small><b>${esc(v)}</b>${ic(I.copy)}</button>`).join('')
    const { L, C, H } = sheetLch
    const set = (k, v, txt) => { const el = R.sheetBody.querySelector(`[data-sl="${k}"]`); if (full) el.value = v; R.sheetBody.querySelector(`[data-out="${k}"]`).textContent = txt }
    set('L', (L * 100).toFixed(1), `${Math.round(L * 100)}`)
    set('C', (C * 100).toFixed(2), C.toFixed(2))
    set('H', Math.round(H), `${Math.round(H)}°`)
    const grad = (fn, steps) => `linear-gradient(90deg,${Array.from({ length: steps + 1 }, (_, i) => fn(i / steps)).join(',')})`
    R.sheetBody.querySelector('[data-sl=L]').style.background = grad((t) => lchToHex(t, C, H), 8)
    R.sheetBody.querySelector('[data-sl=C]').style.background = grad((t) => lchToHex(L, t * 0.37, H), 8)
    R.sheetBody.querySelector('[data-sl=H]').style.background = grad((t) => lchToHex(L, C, t * 360), 12)
    const tints = Array.from({ length: 9 }, (_, i) => { const tl = 0.96 - i * 0.095; return lchToHex(tl, C * (0.4 + 0.6 * Math.sin(Math.PI * clamp(tl, 0.05, 0.95))), H) })
    const curT = tints.reduce((b, t, i) => (Math.abs(hexToLch(t).L - lc.L) < Math.abs(hexToLch(tints[b]).L - lc.L) ? i : b), 0)
    q2('tints').innerHTML = tints.map((t, i) => `<button class="tint${i === curT ? ' cur' : ''}" data-tint="${t}" style="background:${t}" aria-label="Use ${t}"></button>`).join('')
    const hin = q2('hexin')
    if (full || document.activeElement !== hin) hin.value = hex.slice(1)
  }
  function setSheetColor(hex, fromSlider) {
    if (sheetIdx < 0 || !hex) return
    if (!sheetDirty) { pushHistory(); sheetDirty = true }
    colors[sheetIdx] = hex
    locks[sheetIdx] = true
    if (!fromSlider) sheetLch = hexToLch(hex)
    paintHero(false); paintSheet(!fromSlider)
    schedulePaintRest()
  }
  let restT = 0
  function schedulePaintRest() { clearTimeout(restT); restT = setTimeout(() => { persist(); paintChrome(); paintHarmony(); paintPairs(); paintExport() }, 140) }
  function closeSheet() {
    if (sheetIdx < 0 && !app.classList.contains('sheet-on')) return
    app.classList.remove('sheet-on'); R.sheet.style.transform = ''
    sheetIdx = -1
    try { document.activeElement?.blur?.() } catch {}
    clearTimeout(restT); persist(); paintChrome(); paintHarmony(); paintPairs(); paintExport()
  }
  R.sheetBody.addEventListener('input', (e) => {
    const sl = e.target.closest?.('[data-sl]')
    if (!sl || sheetIdx < 0) return
    const v = +sl.value
    if (sl.dataset.sl === 'L') sheetLch.L = v / 100
    if (sl.dataset.sl === 'C') sheetLch.C = v / 100
    if (sl.dataset.sl === 'H') sheetLch.H = v
    setSheetColor(lchToHex(sheetLch.L, sheetLch.C, sheetLch.H), true)
  })
  R.sheetBody.addEventListener('keydown', (e) => { if (e.target.dataset?.r2 === 'hexin' && e.key === 'Enter') { e.preventDefault(); applyHex() } })
  function applyHex() {
    const inp = q2('hexin')
    const hex = normHex(inp.value)
    if (!hex) { inp.parentElement.classList.remove('nope'); void inp.offsetWidth; inp.parentElement.classList.add('nope'); toast('Use 3 or 6 hex digits, like E8503A'); return }
    setSheetColor(hex, false)
    try { inp.blur() } catch {}
  }
  // swipe the sheet down to dismiss
  {
    let y0 = null, dy = 0
    R.sheet.addEventListener('touchstart', (e) => { if (e.target.closest('input[type=range]') || (R.sheetBody.scrollTop > 0 && !e.target.closest('.grab'))) return; y0 = e.touches[0].clientY; dy = 0; R.sheet.style.transition = 'none' }, { passive: true })
    R.sheet.addEventListener('touchmove', (e) => { if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0); R.sheet.style.transform = `translateY(${dy}px)` }, { passive: true })
    R.sheet.addEventListener('touchend', () => { if (y0 == null) return; R.sheet.style.transition = ''; y0 = null; if (dy > 90) closeSheet(); else R.sheet.style.transform = '' })
  }

  // ───────────────────────── swipe the palette ─────────────────────────
  {
    let sx = null, sy = 0, t0 = 0, swiped = false
    R.hero.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; t0 = Date.now(); swiped = false })
    R.hero.addEventListener('pointerup', (e) => {
      if (sx == null) return
      const dx = e.clientX - sx, dy = e.clientY - sy
      sx = null
      if (Math.abs(dx) > 56 && Math.abs(dy) < 44 && Date.now() - t0 < 700) { swiped = true; if (dx < 0) regen(); else if (history.length) undoPalette(); else toast('Nothing to go back to yet') }
    })
    R.hero.addEventListener('pointercancel', () => { sx = null })
    // a swipe must not also count as a tap on the band under the finger
    R.hero.addEventListener('click', (e) => { if (swiped) { swiped = false; e.stopPropagation(); e.preventDefault() } }, true)
  }

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('click', (e) => {
    const t = e.target.closest('button, [data-act]')
    if (!t || !app.contains(t)) return
    const d = t.dataset
    if (d.copy != null) return void copyBand(+d.copy)
    if (d.lock != null) return void toggleLock(+d.lock)
    if (d.edit != null) return void openColor(+d.edit)
    if (d.scheme) {
      if (scheme === d.scheme) return void regen()
      scheme = d.scheme; regen()
      t.scrollIntoView?.({ inline: 'center', block: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
      return
    }
    if (d.fmt) { const f = FORMATS.find((x) => x.k === d.fmt); if (f) copy(f.make(), f.label); t.classList.add('done'); setTimeout(() => t.classList.remove('done'), 1200); return }
    if (d.pair) { const [fg, bg] = d.pair.split('|'); return void copy(`color: ${fg};\nbackground: ${bg};`, 'CSS pair') }
    if (d.load) { const p = saved.find((x) => x.id === d.load) || EXAMPLES.find((x) => x.id === d.load); if (p) loadPalette(p); return }
    if (d.del) return void removeSaved(d.del)
    if (d.val) return void copy(d.val, d.val)
    if (d.tint) return void setSheetColor(d.tint, false)
    switch (d.act) {
      case 'gen': return regen()
      case 'undo': return undoPalette()
      case 'fav': return void toggleSave()
      case 'copyAll': return void copy(colors.join(', '), `${n} hex codes`)
      case 'retry': return void loadLib()
      case 'hideEx': hideEx = true; persist(); return paintLib()
      case 'showEx': hideEx = false; persist(); return paintLib()
      case 'close': return closeSheet()
      case 'sheetLock': if (sheetIdx >= 0) { toggleLock(sheetIdx); paintSheet(false) } return
      case 'applyHex': return applyHex()
      case 'toastUndo': { const f = undoFn; undoFn = null; R.toast.classList.remove('on'); f?.(); return }
      case 'minus': return setCount(n - 1)
      case 'plus': return setCount(n + 1)
    }
  })
  R.scrim.addEventListener('click', closeSheet)
  const onKey = (e) => {
    if (e.key === 'Escape' && app.classList.contains('sheet-on')) return closeSheet()
    const tag = (e.target?.tagName || '').toLowerCase()
    if (e.code === 'Space' && tag !== 'input' && tag !== 'textarea' && tag !== 'button' && !app.classList.contains('sheet-on')) { e.preventDefault(); regen() }
  }
  window.addEventListener('keydown', onKey)
  cleanups.push(() => { window.removeEventListener('keydown', onKey); clearTimeout(toastT); clearTimeout(copiedT); clearTimeout(restT) })
  ctx.onPause?.(() => { clearTimeout(copiedT); copiedIdx = -1 })

  applyVars()
  const offTheme = ctx.onThemeChange?.(() => { wheelBg = ''; applyVars(); paintHarmony() })
  if (typeof offTheme === 'function') cleanups.push(offTheme)
  buildHero()
  paintAll(false)
  { const on = R.chips.querySelector('.chip.on'); if (on) R.chips.scrollLeft = Math.max(0, on.offsetLeft - (R.chips.clientWidth - on.offsetWidth) / 2) }
  loadLib()

  // ───────────────────────── styles ─────────────────────────
  function CSS() {
    const P = '#cp-root'
    const MONO = '"SF Mono",ui-monospace,Menlo,"Roboto Mono",monospace'
    return `
#root.cp-host{overflow:hidden!important;overflow:clip!important;padding:0!important;padding-bottom:0!important}
#root.cp-host>#cp-root{overflow:hidden!important;overflow:clip!important;min-height:0}
${P}{position:relative;display:flex;flex-direction:column;height:100%;width:100%;min-width:0!important;overflow:hidden!important;overflow:clip!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
${P} *{box-sizing:border-box}
${P} button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;overflow-wrap:normal;touch-action:manipulation;-webkit-user-select:none;user-select:none}
${P} button:disabled{opacity:.32;cursor:default}
${P} label,${P} p,${P} h1,${P} h2,${P} h3,${P} li{overflow-wrap:normal}
${P} .ic{width:20px;height:20px;flex:none;display:block}
${P} .scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px 24px;display:flex;flex-direction:column;gap:14px}
${P} .scroll>*{flex:none}
${P} .top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:max(0px,env(safe-area-inset-top))}
${P} .brand{display:flex;align-items:center;gap:11px;min-width:0}
${P} .logo{width:38px;height:38px;border-radius:12px;display:flex;overflow:hidden;flex:none;transform:rotate(-8deg);box-shadow:0 4px 14px rgba(0,0,0,.14)}
${P} .logo i{flex:1;transition:background .45s}
${P} h1{margin:0;font-size:21px;font-weight:760;letter-spacing:-.02em;line-height:1.1;white-space:nowrap}
${P} .brand p{margin:2px 0 0;font-size:12.5px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .ib{width:44px;height:44px;min-height:44px!important;min-width:44px!important;border-radius:14px;display:grid;place-items:center;color:var(--mu);font-size:15px!important;flex:none}
${P} .ib:active{transform:scale(.92)}
/* hero: stacked paint bands */
${P} .hero{display:flex;flex-direction:column;height:clamp(300px,50dvh,460px);border-radius:26px;overflow:hidden;isolation:isolate;touch-action:pan-y;
  box-shadow:0 2px 4px rgba(20,16,28,.08),0 18px 40px rgba(20,16,28,.16);border:var(--border);max-width:none!important}
${P} .band{flex:1 1 0;min-height:0;display:flex;align-items:center;gap:2px;padding:0 10px 0 18px;position:relative;
  transition:background-color .5s cubic-bezier(.2,.8,.2,1),color .5s,flex-grow .3s;animation:cp-band .45s cubic-bezier(.2,.9,.3,1.2) both;animation-delay:calc(var(--i)*30ms)}
${P} .b-main{flex:1;min-width:0;height:100%;min-height:0!important;display:flex;flex-direction:column;justify-content:center;align-items:flex-start;text-align:left;gap:1px}
${P} .b-hex{font:700 19px/1.1 ${MONO};letter-spacing:.02em;white-space:nowrap}
${P} .b-hex i{font-style:normal;opacity:.45;margin-right:1px}
${P} .b-name{font-size:12.5px;font-weight:600;opacity:.66;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
${P} .b-ic{width:42px;height:42px;min-height:0!important;min-width:0!important;border-radius:14px;display:grid;place-items:center;opacity:.5;transition:opacity .2s,background .2s,transform .15s;flex:none}
${P} .b-ic:active{transform:scale(.86)}
${P} .band.locked [data-lock]{opacity:1;background:rgba(255,255,255,.2)}
${P} .band.ink-d.locked [data-lock]{background:rgba(0,0,0,.09)}
${P} .band.locked .b-hex::after{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:currentColor;margin-left:8px;vertical-align:middle;opacity:.7}
${P} .b-ic.pop{animation:cp-pop .38s cubic-bezier(.3,1.6,.5,1)}
${P} .band.flash::before{content:"";position:absolute;inset:0;background:currentColor;opacity:0;animation:cp-flash .5s ease-out;pointer-events:none}
${P} .hint{margin:-4px 0 0;text-align:center;font-size:12.5px;color:var(--mu)}
/* harmony chips + count */
${P} .ctrl{display:flex;flex-direction:column;gap:8px;margin:0 -16px;max-width:none!important;width:auto}
${P} .chips{display:flex;gap:8px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;padding:4px 16px 14px;margin-bottom:-8px;scroll-padding:0 16px;max-width:none!important}
${P} .chips::-webkit-scrollbar{display:none}
${P} .chip{flex:none;display:inline-flex;align-items:center;gap:6px;height:40px;min-height:40px!important;padding:0 15px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--chip-shadow);font-size:14.5px!important;font-weight:640;white-space:nowrap;color:var(--tx);transition:background .2s,color .2s,transform .12s}
${P} .chip .ic{width:16px;height:16px;color:var(--ac)}
${P} .chip.on{background:var(--ink);color:var(--ink-tx);border-color:transparent}
${P} .chip.on .ic{color:inherit}
${P} .chip:active{transform:scale(.95)}
${P} .count{display:flex;align-items:center;justify-content:center;gap:4px;padding:0 16px}
${P} .count b{min-width:76px;text-align:center;font-size:15px;font-weight:700}
${P} .count b::after{content:" colors";font-weight:550;color:var(--mu)}
${P} .st{width:44px;height:36px;min-height:36px!important;min-width:0!important;border-radius:12px;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--chip-shadow);color:var(--tx)}
${P} .st .ic{width:18px;height:18px}
${P} .st:active{transform:scale(.92)}
/* cards */
${P} .card{background:var(--sf);border-radius:22px;padding:16px;box-shadow:var(--shadow);border:var(--border)}
${P} .ch{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:28px;margin-bottom:8px}
${P} h2{margin:0;font-size:17px;font-weight:730;letter-spacing:-.01em}
${P} .meta{font-size:13px;color:var(--mu);font-weight:550;white-space:nowrap}
${P} .lnk{font-size:14px!important;font-weight:650;color:var(--ac);min-height:36px!important;padding:0 2px;white-space:nowrap}
${P} .lnk.solo{margin-top:6px}
/* harmony card */
${P} .harm{display:flex;gap:16px;align-items:center}
${P} .wheel{position:relative;width:132px;height:132px;flex:none;border-radius:50%;background:var(--wheel);max-width:none!important}
${P} .wheel::before{content:"";position:absolute;inset:0;border-radius:50%;background:radial-gradient(closest-side,var(--wheel-mid) 6%,color-mix(in srgb,var(--wheel-mid) 55%,transparent) 48%,transparent 100%)}
${P} .wheel svg{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;overflow:visible}
${P} .wheel .spk line{stroke:var(--tx);stroke-opacity:.18;stroke-width:.7;stroke-dasharray:1.6 1.8}
${P} .wheel .geo polygon,${P} .wheel .geo polyline{fill:color-mix(in srgb,var(--tx) 6%,transparent);stroke:var(--tx);stroke-opacity:.55;stroke-width:1;stroke-linejoin:round}
${P} .wheel .dot{stroke:#fff;stroke-width:1.8;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.3));animation:cp-dot .5s cubic-bezier(.3,1.5,.5,1) both;animation-delay:var(--d);transform-box:fill-box;transform-origin:center}
${P} .harm-tx{min-width:0;flex:1}
${P} .eyebrow{display:block;font-size:11.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ac)}
${P} .harm-tx h2{margin:3px 0 4px;font-size:19px}
${P} .harm-tx p{margin:0;font-size:13.5px;line-height:1.4;color:var(--mu)}
${P} .facts{display:flex;gap:16px;margin-top:10px}
${P} .facts span{display:flex;flex-direction:column;font-size:11.5px;color:var(--mu);white-space:nowrap}
${P} .facts b{font-size:15px;font-weight:720;color:var(--tx)}
/* pairs */
${P} .pairs{display:flex;flex-direction:column;gap:8px}
${P} .pair{display:grid;grid-template-columns:auto 1fr;grid-template-rows:auto auto;column-gap:12px;align-items:center;text-align:left;min-height:62px!important;padding:6px;border-radius:16px;background:var(--sf2);animation:cp-in .4s both;animation-delay:var(--d)}
${P} .pair:active{transform:scale(.98)}
${P} .pair-sw{grid-row:1/3;width:104px;height:50px;border-radius:12px;display:flex;flex-direction:column;justify-content:center;padding:0 11px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06);transition:background .45s,color .45s}
${P} .pair-sw b{font-size:19px;font-weight:780;line-height:1}
${P} .pair-sw small{font-size:10.5px;font-weight:600;margin-top:2px;white-space:nowrap}
${P} .pair-tx{display:flex;align-items:center;gap:8px;align-self:end}
${P} .pair-tx b{font-size:16px;font-weight:740}
${P} .pair-tx em{font-style:normal;font-size:11px;font-weight:750;letter-spacing:.03em;padding:2px 8px;border-radius:8px;white-space:nowrap}
${P} .g3{background:color-mix(in srgb,var(--g3) 15%,transparent);color:var(--g3)}
${P} .g2{background:color-mix(in srgb,var(--g2) 15%,transparent);color:var(--g2)}
${P} .g1{background:color-mix(in srgb,var(--g1) 16%,transparent);color:var(--g1)}
${P} .g0{background:var(--hair);color:var(--mu)}
${P} .pair-hex{align-self:start;font:550 12px/1.3 ${MONO};color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* export */
${P} .fmts{display:flex;flex-direction:column}
${P} .fmt{display:flex;align-items:center;gap:10px;min-height:58px!important;text-align:left;border-top:1px solid var(--hair);padding:6px 0}
${P} .fmt:first-child{border-top:0}
${P} .fmt:active{opacity:.6}
${P} .fmt-tx{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
${P} .fmt-tx b{font-size:15px;font-weight:650}
${P} .fmt-tx code{font:500 12px/1.3 ${MONO};color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .fmt-c{width:38px;height:38px;border-radius:12px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac);flex:none;transition:background .2s}
${P} .fmt-c .ic{width:18px;height:18px}
${P} .fmt.done .fmt-c{background:var(--ac);color:var(--ink-tx)}
/* library */
${P} .lib-row{display:flex;align-items:center;gap:2px;border-top:1px solid var(--hair);animation:cp-in .4s both;animation-delay:var(--d)}
${P} .ch+.lib-row,${P} .ex-h+.lib-row{border-top:0}
${P} .lib-main{flex:1;min-width:0;display:flex;align-items:center;gap:12px;text-align:left;min-height:64px!important;padding:8px 0}
${P} .lib-main:active{opacity:.6}
${P} .strip{display:flex;width:86px;height:42px;border-radius:12px;overflow:hidden;flex:none;box-shadow:inset 0 0 0 1px rgba(0,0,0,.05)}
${P} .strip i{flex:1}
${P} .lib-tx{min-width:0}
${P} .lib-tx b{display:flex;align-items:center;gap:7px;font-size:15.5px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .lib-tx b em{font-style:normal;font-size:10.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;padding:2px 7px;border-radius:7px;background:var(--sf2);color:var(--mu)}
${P} .lib-tx small{display:block;font-size:13px;color:var(--mu);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .x .ic{width:17px;height:17px}
${P} .ex-h{display:flex;align-items:center;justify-content:space-between;margin-top:6px;padding-top:8px;border-top:1px solid var(--hair)}
${P} .ex-h span{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--mu)}
${P} .ch+.ex-h{border-top:0;margin-top:0;padding-top:0}
${P} .empty{margin:2px 0 4px;font-size:14px;line-height:1.45;color:var(--mu)}
${P} .empty .inl{display:inline-block;width:16px;height:16px;vertical-align:-3px;color:var(--ac)}
${P} .sk{height:58px;border-radius:14px;margin-top:8px;background:linear-gradient(90deg,var(--sf2) 30%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 70%) 0 0/300% 100%;animation:cp-sh 1.2s linear infinite}
${P} .err{display:flex;align-items:center;justify-content:space-between;gap:12px}
${P} .err p{margin:0;font-size:14px;line-height:1.4;color:var(--mu)}
${P} .pill{min-height:44px!important;padding:0 18px;border-radius:14px;font-size:15px!important;font-weight:650;background:var(--ac-soft);color:var(--ac);white-space:nowrap;flex:none}
${P} .pill.solid{background:var(--ink);color:var(--ink-tx)}
${P} .pill:active{transform:scale(.96)}
${P} .foot{margin:0 6px;font-size:12px;line-height:1.45;color:var(--mu);text-align:center}
/* dock */
${P} .dock{flex:none;display:flex;align-items:center;gap:10px;padding:10px 16px max(12px,env(safe-area-inset-bottom));background:color-mix(in srgb,var(--bg) 86%,transparent);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border-top:1px solid var(--hair);position:relative;z-index:5}
${P} .ib2{width:54px;height:54px;min-height:54px!important;min-width:54px!important;border-radius:18px;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx);flex:none;transition:transform .12s,color .2s}
${P} .ib2 .ic{width:22px;height:22px}
${P} .ib2:active{transform:scale(.92)}
${P} .fav.on{color:#e11d48}
${P} .fav.on .ic{fill:currentColor}
${P} .fav.burst .ic{animation:cp-heart .5s cubic-bezier(.3,1.6,.5,1)}
${P} .gen{flex:1;height:54px;min-height:54px!important;border-radius:18px;display:flex;align-items:center;justify-content:center;gap:12px;background:var(--ink);color:var(--ink-tx);font-size:17px!important;font-weight:720;letter-spacing:-.01em;box-shadow:0 8px 22px rgba(20,16,28,.22);transition:transform .12s}
${P} .gen:active{transform:scale(.97)}
${P} .gen-dots{display:flex}
${P} .gen-dots i{width:14px;height:14px;border-radius:50%;margin-left:-5px;border:2px solid var(--ink);box-shadow:inset 0 0 0 1px rgba(128,128,128,.4);transition:background .45s}
${P} .gen-dots i:first-child{margin-left:0}
${P} .gen.pulse .gen-dots{animation:cp-spin .55s cubic-bezier(.3,1.3,.5,1)}
/* sheet */
${P} .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;pointer-events:none;transition:opacity .25s;z-index:20}
${P} #cp-sheet{position:absolute;left:0;right:0;bottom:0;z-index:21;max-width:none!important;width:100%;max-height:90%!important;display:flex;flex-direction:column;overflow:hidden!important;background:var(--sf);border-radius:26px 26px 0 0;
  transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.3,1);box-shadow:0 -10px 40px rgba(0,0,0,.2);border-top:var(--border)}
${P}.sheet-on .scrim{opacity:1;pointer-events:auto}
${P}.sheet-on #cp-sheet{transform:translateY(0)}
${P} .grab{height:24px;flex:none;display:grid;place-items:center;touch-action:none}
${P} .grab::after{content:"";width:38px;height:5px;border-radius:3px;background:var(--hair)}
${P} .sheet-body{overflow-y:auto;overscroll-behavior:contain;padding:0 18px max(18px,env(safe-area-inset-bottom))}
${P} .sw-big{height:112px;border-radius:20px;display:flex;align-items:flex-end;justify-content:space-between;padding:14px 10px 12px 16px;transition:background .2s,color .2s;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06)}
${P} .sw-tx b{display:block;font:700 24px/1.1 ${MONO};letter-spacing:.02em}
${P} .sw-tx span{font-size:14px;font-weight:600;opacity:.7}
${P} .big-lock{opacity:.85;background:rgba(127,127,127,.16)}
${P} .vals{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
${P} .val{display:grid;grid-template-columns:1fr auto;grid-template-rows:auto auto;column-gap:6px;align-items:center;text-align:left;min-height:54px!important;padding:8px 10px 8px 12px;border-radius:14px;background:var(--sf2)}
${P} .val small{font-size:10.5px;font-weight:720;letter-spacing:.06em;color:var(--mu)}
${P} .val b{grid-row:2;font:600 12.5px/1.25 ${MONO};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
${P} .val .ic{grid-row:1/3;grid-column:2;width:16px;height:16px;color:var(--mu)}
${P} .val:active{transform:scale(.97)}
@media (max-width:379px){${P} .vals{grid-template-columns:1fr;gap:6px}${P} .val{grid-template-columns:62px 1fr auto;grid-template-rows:auto;min-height:44px!important;padding:6px 10px 6px 12px}${P} .val small{grid-row:1;grid-column:1}${P} .val b{grid-row:1;grid-column:2}${P} .val .ic{grid-row:1;grid-column:3}}
${P} .lbl{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:12px;font-weight:720;color:var(--mu);text-transform:uppercase;letter-spacing:.06em;margin:16px 0 6px}
${P} .lbl small{font-size:11.5px;font-weight:550;letter-spacing:0;text-transform:none}
${P} .sl{display:grid;grid-template-columns:76px 1fr 44px;align-items:center;gap:10px;min-height:44px}
${P} .sl span{font-size:14px;font-weight:600}
${P} .sl output{font:600 13px/1 ${MONO};text-align:right;color:var(--mu)}
${P} .sl input{-webkit-appearance:none;appearance:none;width:100%;height:28px;min-height:28px!important;margin:0;border-radius:14px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.08);touch-action:none;font-size:16px;max-width:none!important}
${P} .sl input::-webkit-slider-thumb{-webkit-appearance:none;width:30px;height:30px;border-radius:50%;background:#fff;border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35),inset 0 0 0 1px rgba(0,0,0,.06)}
${P} .sl input::-moz-range-thumb{width:26px;height:26px;border-radius:50%;background:#fff;border:0;box-shadow:0 1px 4px rgba(0,0,0,.35)}
${P} .tints{display:grid;grid-template-columns:repeat(9,1fr);gap:5px}
${P} .tint{height:40px;min-height:40px!important;min-width:0!important;border-radius:10px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06);transition:transform .12s}
${P} .tint.cur{box-shadow:0 0 0 2px var(--sf),0 0 0 4px var(--tx)}
${P} .tint:active{transform:scale(.9)}
${P} .hexin{display:flex;align-items:center;gap:6px;margin-top:14px;border-radius:16px;background:var(--sf2);padding:4px 4px 4px 14px;border:1.5px solid transparent}
${P} .hexin:focus-within{border-color:var(--ac)}
${P} .hexin span{font:700 17px/1 ${MONO};color:var(--mu)}
${P} .hexin input{flex:1;min-width:0;height:44px;min-height:44px;border:0;background:transparent;color:var(--tx);font:600 17px/1 ${MONO}!important;letter-spacing:.04em;outline:none;padding:0;text-transform:uppercase}
${P} .hexin.nope{animation:cp-nope .36s}
${P} .sheet-acts{display:flex;gap:10px;margin-top:16px}
${P} .sheet-acts .pill{flex:1;min-height:52px!important}
/* toast */
${P} .toast{position:absolute;left:16px;right:16px;bottom:calc(90px + env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;padding:6px 8px 6px 16px;border-radius:16px;
  background:#16141b;color:#fff;font-size:14.5px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transform:translateY(30px);opacity:0;transition:transform .3s cubic-bezier(.2,.9,.3,1.1),opacity .2s;pointer-events:none}
${P} .toast span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
${P} .toast.on{transform:none;opacity:1;pointer-events:auto}
${P} .toast button{min-height:36px!important;padding:0 12px;border-radius:10px;color:#fda4af;font-weight:700;font-size:14.5px!important;flex:none}
${P}.sheet-on .toast{bottom:auto;top:max(14px,env(safe-area-inset-top))}
${P} .sr{position:absolute!important;width:1px!important;height:1px!important;min-height:0!important;padding:0!important;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);border:0;opacity:0}
/* compact card: just the palette and the button */
${P}.compact .scroll{padding:10px 10px 0;overflow:hidden}
${P}.compact .top,${P}.compact .hint,${P}.compact .ctrl,${P}.compact .card,${P}.compact .foot{display:none}
${P}.compact .hero{height:100%;flex:1 1 auto;border-radius:20px;box-shadow:0 1px 2px rgba(20,16,28,.08),0 3px 8px rgba(20,16,28,.08)}
${P}.compact .scroll>.hero{flex:1 1 auto}
${P}.compact .b-hex{font-size:16px}
${P}.compact .b-name{display:none}
${P}.compact .b-ic{width:36px;height:36px}
${P}.compact [data-edit]{display:none}
${P}.compact .dock{padding:10px;border-top:0;background:transparent;-webkit-backdrop-filter:none;backdrop-filter:none}
${P}.compact .ib2{width:46px;height:46px;min-height:46px!important;min-width:46px!important;border-radius:15px}
${P}.compact .gen{height:46px;min-height:46px!important;border-radius:15px;font-size:16px!important}
${P}.compact .toast{bottom:68px}
@keyframes cp-band{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes cp-pop{0%{transform:scale(1)}40%{transform:scale(1.28)}100%{transform:scale(1)}}
@keyframes cp-heart{0%{transform:scale(1)}35%{transform:scale(1.4)}100%{transform:scale(1)}}
@keyframes cp-flash{0%{opacity:.22}100%{opacity:0}}
@keyframes cp-dot{from{transform:scale(0)}to{transform:scale(1)}}
@keyframes cp-spin{0%{transform:rotate(0)}100%{transform:rotate(360deg)}}
@keyframes cp-nope{0%,100%{transform:translateX(0)}25%{transform:translateX(-5px)}75%{transform:translateX(5px)}}
@keyframes cp-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes cp-sh{from{background-position:100% 0}to{background-position:0 0}}
@media (prefers-reduced-motion:reduce){${P} *{animation:none!important;transition:none!important}}
`
  }
}
