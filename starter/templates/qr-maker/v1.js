// nexow:mobile-ready
// QR Maker — turn a link, your Wi-Fi, a note or a contact card into a QR code on a paper sticker,
// style it (ink, module shape, error correction, a label) and save it as a crisp PNG.
//
// Everything is computed on the device: the QR encoder below is hand-written (byte mode,
// versions 1–40, ECC L/M/Q/H, all eight masks scored), so there is no library and no network.
//
// STORAGE
//   ctx.store  qr:<id> -> { id, name, type ('link'|'wifi'|'text'|'contact'), f: {fields}, st: {style}, at }
//              meta    -> { examplesHidden: bool }   the four example codes in "Saved" are virtual,
//                                                   never written; removing them sets this flag.
//   ctx.state  { type, f: { link, wifi, text, contact }, ex: { <type>: bool }, st: { ink, shape, ecc, lab, label } }
//              (the drafts on screen; ex marks a tab still showing its example content)
// Look: a graphite "viewfinder" with signal-orange corner brackets holding a white paper sticker.

// ───────────────────────── QR encoder (after Project Nayuki's reference design) ─────────────────────────
// QR-ENCODER-START
const QR_ECL = { L: 0, M: 1, Q: 2, H: 3 }
const QR_FORMAT_BITS = [1, 0, 3, 2]
const QR_ECC_PER_BLOCK = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30]
]
const QR_NUM_BLOCKS = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81]
]
function qrRawModules(v) {
  let r = (16 * v + 128) * v + 64
  if (v >= 2) { const na = Math.floor(v / 7) + 2; r -= (25 * na - 10) * na - 55; if (v >= 7) r -= 36 }
  return r
}
function qrDataCodewords(v, e) { return Math.floor(qrRawModules(v) / 8) - QR_ECC_PER_BLOCK[e][v] * QR_NUM_BLOCKS[e][v] }
function qrMaxBytes(eclName) { const e = QR_ECL[eclName] ?? 1; return Math.floor((qrDataCodewords(40, e) * 8 - 20) / 8) }
function gfMul(x, y) {
  let z = 0
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x }
  return z & 0xff
}
function rsDivisor(deg) {
  const r = new Array(deg).fill(0); r[deg - 1] = 1
  let root = 1
  for (let i = 0; i < deg; i++) {
    for (let j = 0; j < deg; j++) { r[j] = gfMul(r[j], root); if (j + 1 < deg) r[j] ^= r[j + 1] }
    root = gfMul(root, 2)
  }
  return r
}
function rsRemainder(data, div) {
  const r = div.map(() => 0)
  for (const b of data) {
    const f = b ^ r.shift(); r.push(0)
    for (let i = 0; i < div.length; i++) r[i] ^= gfMul(div[i], f)
  }
  return r
}
function qrAlignPos(v) {
  if (v === 1) return []
  const na = Math.floor(v / 7) + 2
  const step = Math.floor((v * 8 + na * 3 + 5) / (na * 4 - 4)) * 2
  const out = [6]
  for (let p = v * 4 + 10; out.length < na; p -= step) out.splice(1, 0, p)
  return out
}
const QR_MASKS = [
  (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x, y) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => (((x + y) % 2) + (x * y) % 3) % 2 === 0
]
function qrPenalty(M, n) {
  let p = 0, dark = 0
  const P1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], P2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1]
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < n; a++) {
      let run = 1
      const at = (b) => (pass ? M[b * n + a] : M[a * n + b])
      for (let b = 0; b < n; b++) {
        const v = at(b)
        if (pass === 0 && v) dark++
        if (b > 0) { if (v === at(b - 1)) { run++; if (run === 5) p += 3; else if (run > 5) p++ } else run = 1 }
        if (b + 11 <= n) {
          let m1 = true, m2 = true
          for (let k = 0; k < 11 && (m1 || m2); k++) { const w = at(b + k); if (w !== P1[k]) m1 = false; if (w !== P2[k]) m2 = false }
          if (m1) p += 40; if (m2) p += 40
        }
      }
    }
  }
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) {
    const v = M[y * n + x]
    if (v === M[y * n + x + 1] && v === M[(y + 1) * n + x] && v === M[(y + 1) * n + x + 1]) p += 3
  }
  const total = n * n
  p += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10
  return p
}
function qrEncode(bytes, eclName, forceMask = -1) {
  const e = QR_ECL[eclName] ?? 1
  let ver = 0
  for (let v = 1; v <= 40; v++) { const cc = v <= 9 ? 8 : 16; if (4 + cc + bytes.length * 8 <= qrDataCodewords(v, e) * 8) { ver = v; break } }
  if (!ver) return null
  const bits = []
  const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1) }
  push(4, 4); push(bytes.length, ver <= 9 ? 8 : 16)
  for (const b of bytes) push(b, 8)
  const cap = qrDataCodewords(ver, e) * 8
  push(0, Math.min(4, cap - bits.length))
  push(0, (8 - (bits.length % 8)) % 8)
  for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) push(pad, 8)
  const data = []
  for (let i = 0; i < bits.length; i += 8) { let b = 0; for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]; data.push(b) }
  const nb = QR_NUM_BLOCKS[e][ver], el = QR_ECC_PER_BLOCK[e][ver], raw = Math.floor(qrRawModules(ver) / 8)
  const nShort = nb - (raw % nb), shortLen = Math.floor(raw / nb)
  const div = rsDivisor(el), blocks = []
  for (let i = 0, k = 0; i < nb; i++) {
    const d = data.slice(k, k + shortLen - el + (i < nShort ? 0 : 1)); k += d.length
    const ec = rsRemainder(d, div)
    if (i < nShort) d.push(0)
    blocks.push(d.concat(ec))
  }
  const cw = []
  for (let i = 0; i < blocks[0].length; i++) for (let j = 0; j < nb; j++) if (i !== shortLen - el || j >= nShort) cw.push(blocks[j][i])
  const n = ver * 4 + 17, M = new Uint8Array(n * n), F = new Uint8Array(n * n)
  const set = (x, y, d) => { M[y * n + x] = d ? 1 : 0; F[y * n + x] = 1 }
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0) }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy
      if (x >= 0 && x < n && y >= 0 && y < n) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(x, y, d !== 2 && d !== 4) }
    }
  }
  finder(3, 3); finder(n - 4, 3); finder(3, n - 4)
  const ap = qrAlignPos(ver), na = ap.length
  for (let i = 0; i < na; i++) for (let j = 0; j < na; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) continue
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ap[i] + dx, ap[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
  }
  const drawFormat = (mask) => {
    const d = (QR_FORMAT_BITS[e] << 3) | mask
    let r = d
    for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537)
    const b = ((d << 10) | r) ^ 0x5412, bit = (i) => (b >>> i) & 1
    for (let i = 0; i <= 5; i++) set(8, i, bit(i))
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8))
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i))
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i))
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i))
    set(8, n - 8, 1)
  }
  drawFormat(0)
  if (ver >= 7) {
    let r = ver
    for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25)
    const b = (ver << 12) | r
    for (let i = 0; i < 18; i++) { const bt = (b >>> i) & 1, a = n - 11 + (i % 3), c = Math.floor(i / 3); set(a, c, bt); set(c, a, bt) }
  }
  let bi = 0
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, up = ((right + 1) & 2) === 0, y = up ? n - 1 - vert : vert
      if (!F[y * n + x] && bi < cw.length * 8) { M[y * n + x] = (cw[bi >>> 3] >>> (7 - (bi & 7))) & 1; bi++ }
    }
  }
  const applyMask = (m) => { const f = QR_MASKS[m]; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!F[y * n + x] && f(x, y)) M[y * n + x] ^= 1 }
  let best = forceMask
  if (best < 0 || best > 7) {
    let min = Infinity
    for (let m = 0; m < 8; m++) { applyMask(m); drawFormat(m); const pen = qrPenalty(M, n); if (pen < min) { min = pen; best = m } applyMask(m) }
  }
  applyMask(best); drawFormat(best)
  return { n, M, ver, ecl: eclName, mask: best, bytes: bytes.length, ap }
}
// QR-ENCODER-END

// ───────────────────────── drawing a code (shared by the sticker, the library and the PNG) ─────────────────────────
function drawCode(g, qr, x0, y0, px, ink, shape, reveal = 1) {
  const { n, M } = qr
  const c = px / n
  const inF = (x, y) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7)
  const dk = (x, y) => x >= 0 && y >= 0 && x < n && y < n && M[y * n + x] === 1 && !inF(x, y)
  // dotted codes keep their skeleton (timing lines + alignment eyes) solid so cameras lock on
  const ap = qr.ap || [], last = ap.length - 1
  const inA = (x, y) => ap.some((ax, i) => ap.some((ay, j) => !((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) && Math.abs(x - ax) <= 2 && Math.abs(y - ay) <= 2))
  const solid = shape === 'dots' ? (x, y) => x === 6 || y === 6 || inA(x, y) : () => false
  const k = (x, y) => (reveal >= 1 ? 1 : Math.max(0, Math.min(1, (reveal * 1.5 - (x + y) / (2 * n - 2)) / 0.5)))
  const rr = (p, x, y, w, h, tl, tr, br, bl) => {
    p.moveTo(x + tl, y); p.arcTo(x + w, y, x + w, y + h, tr); p.arcTo(x + w, y + h, x, y + h, br)
    p.arcTo(x, y + h, x, y, bl); p.arcTo(x, y, x + w, y, tl); p.closePath()
  }
  g.fillStyle = ink
  const p = new Path2D()
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!dk(x, y)) continue
    const s = k(x, y); if (s <= 0) continue
    const w = c * s, ox = x0 + x * c + (c - w) / 2, oy = y0 + y * c + (c - w) / 2
    if (shape === 'dots' && !solid(x, y)) { const q = w * 0.94, o2 = (w - q) / 2, r = q * 0.42; rr(p, ox + o2, oy + o2, q, q, r, r, r, r) }
    else if (shape !== 'square') {
      const sk = shape === 'dots', nb = (a, b) => dk(a, b) && (!sk || solid(a, b))
      const r = w / 2, u = nb(x, y - 1), d = nb(x, y + 1), l = nb(x - 1, y), ri = nb(x + 1, y)
      // overlap a hair so neighbours fuse without seams
      const e = s >= 1 ? 0.3 : 0
      rr(p, ox - (l ? e : 0), oy - (u ? e : 0), w + (l ? e : 0) + (ri ? e : 0), w + (u ? e : 0) + (d ? e : 0), !u && !l ? r : 0, !u && !ri ? r : 0, !d && !ri ? r : 0, !d && !l ? r : 0)
    } else p.rect(ox - 0.15, oy - 0.15, w + 0.3, w + 0.3)
  }
  g.fill(p)
  for (const [fx, fy] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
    const s = k(fx + 3, fy + 3); if (s <= 0) continue
    const cx = x0 + (fx + 3.5) * c, cy = y0 + (fy + 3.5) * c
    const o = 7 * c * s, i = 5 * c * s, m = 3 * c * s
    const fp = new Path2D()
    const R = shape === 'square' ? [0, 0, 0] : shape === 'dots' ? [o * 0.3, i * 0.24, m * 0.5] : [o * 0.3, i * 0.24, m * 0.3]
    rr(fp, cx - o / 2, cy - o / 2, o, o, R[0], R[0], R[0], R[0])
    rr(fp, cx - i / 2, cy - i / 2, i, i, R[1], R[1], R[1], R[1])
    g.fill(fp, 'evenodd')
    const cp = new Path2D()
    rr(cp, cx - m / 2, cy - m / 2, m, m, R[2], R[2], R[2], R[2])
    g.fill(cp)
  }
}

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('qm')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const coarse = (() => { try { return matchMedia('(pointer: coarse)').matches } catch { return false } })()
  const cleanups = []
  let dead = false
  ctx.onCleanup(() => { dead = true; cleanups.forEach((f) => { try { f() } catch {} }) })

  // ───────────────────────── palette ─────────────────────────
  const hexRgb = (h) => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h || '').trim())
    if (!m) return null
    let s = m[1]
    if (s.length === 3) s = s.split('').map((x) => x + x).join('')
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
    const bg = dark ? mix(bg0, '#15120f', 0.5) : mix(bg0, '#eeece8', 0.92)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.055) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', '#3a3226', 0.07),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.47),
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#ffffff', '#2a2218', 0.12),
      '--ac': dark ? '#ff6b2c' : '#de4a0c',
      '--ac-soft': dark ? mix(bg, '#ff6b2c', 0.17) : mix('#ffffff', '#de4a0c', 0.1),
      '--ac-ink': dark ? '#1f0b02' : '#ffffff',
      '--stage': dark ? mix(bg, '#26272c', 0.75) : '#17181c',
      '--stage-line': dark ? mix(bg, tx, 0.13) : 'transparent',
      '--ok': dark ? '#3ddc97' : '#0e9f6e',
      '--warn': dark ? '#ffb340' : '#c27803',
      '--bad': dark ? '#ff6b6b' : '#d92d20',
      '--shadow': dark ? '0 0 #0000' : '0 1px 2px rgba(40,30,20,.05), 0 10px 28px rgba(40,30,20,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(20,16,10,.34)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── model ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const fmtDay = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const utf8 = (() => { try { const te = new TextEncoder(); return (s) => te.encode(s) } catch { return (s) => Uint8Array.from(unescape(encodeURIComponent(s)), (ch) => ch.charCodeAt(0)) } })()
  const INKS = [
    { id: 'ink', name: 'Ink', c: '#16171b' }, { id: 'signal', name: 'Signal orange', c: '#d6460c' },
    { id: 'cobalt', name: 'Cobalt', c: '#1e48c8' }, { id: 'forest', name: 'Forest', c: '#14653a' },
    { id: 'plum', name: 'Plum', c: '#6a2aa8' }, { id: 'berry', name: 'Berry', c: '#a3123c' }
  ]
  const inkOf = (id) => (INKS.find((i) => i.id === id) || INKS[0]).c
  const SHAPES = ['square', 'rounded', 'dots']
  const ECCS = { L: ['7%', 'Smallest code', 'survives 7% damage'], M: ['15%', 'Balanced', 'survives 15% damage'], Q: ['25%', 'Sturdy', 'survives 25% damage'], H: ['30%', 'Toughest', 'survives 30% damage — best for print and stickers'] }
  const SECS = { WPA: 'WPA / WPA3', WEP: 'WEP', nopass: 'Open' }
  const TYPES = {
    link: { label: 'Link', title: 'Share a link', cap: 'Scan to open' },
    wifi: { label: 'Wi-Fi', title: 'Share your Wi-Fi', cap: 'Scan to join Wi-Fi' },
    text: { label: 'Text', title: 'Share a note', cap: 'Scan me' },
    contact: { label: 'Contact', title: 'Share a contact', cap: 'Scan to save contact' }
  }
  const EX = {
    link: { url: 'https://en.wikipedia.org/wiki/QR_code' },
    wifi: { ssid: 'Lakehouse Guest', pass: 'sunny-pier-42', sec: 'WPA', hidden: false },
    text: { text: 'Back in 15 minutes — ring the bell if it’s urgent.' },
    contact: { name: 'Alex Rivera', phone: '+1 415 555 0142', email: 'alex@example.com', org: 'Rivera Studio' }
  }
  const BLANK = { link: { url: '' }, wifi: { ssid: '', pass: '', sec: 'WPA', hidden: false }, text: { text: '' }, contact: { name: '', phone: '', email: '', org: '' } }
  const EXAMPLES = [
    { id: 'ex:wifi', name: 'Guest Wi-Fi', type: 'wifi', f: { ...EX.wifi }, st: { ink: 'cobalt', shape: 'rounded', ecc: 'M', lab: true, label: '' }, ex: true },
    { id: 'ex:card', name: 'Alex Rivera', type: 'contact', f: { ...EX.contact }, st: { ink: 'ink', shape: 'square', ecc: 'M', lab: true, label: '' }, ex: true },
    { id: 'ex:menu', name: 'Café menu', type: 'link', f: { url: 'https://example.com/menu' }, st: { ink: 'forest', shape: 'rounded', ecc: 'Q', lab: true, label: 'Scan for the menu' }, ex: true },
    { id: 'ex:note', name: 'Back soon', type: 'text', f: { ...EX.text }, st: { ink: 'signal', shape: 'square', ecc: 'M', lab: true, label: '' }, ex: true }
  ]
  const str = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '')
  const cleanF = (type, f) => {
    f = f && typeof f === 'object' ? f : {}
    if (type === 'link') return { url: str(f.url, 2000) }
    if (type === 'wifi') return { ssid: str(f.ssid, 64), pass: str(f.pass, 128), sec: SECS[f.sec] ? f.sec : 'WPA', hidden: !!f.hidden }
    if (type === 'text') return { text: str(f.text, 3000) }
    return { name: str(f.name, 80), phone: str(f.phone, 40), email: str(f.email, 120), org: str(f.org, 80) }
  }
  const cleanSt = (s) => {
    s = s && typeof s === 'object' ? s : {}
    return { ink: INKS.some((i) => i.id === s.ink) ? s.ink : 'ink', shape: SHAPES.includes(s.shape) ? s.shape : 'rounded', ecc: ECCS[s.ecc] ? s.ecc : 'M', lab: s.lab !== false, label: str(s.label, 40) }
  }

  const S0 = ctx.state && typeof ctx.state === 'object' ? ctx.state : {}
  let type = TYPES[S0.type] ? S0.type : 'link'
  const exOn = {}, fields = {}
  for (const t in TYPES) {
    exOn[t] = S0.ex && typeof S0.ex === 'object' && t in S0.ex ? !!S0.ex[t] : !(S0.f && S0.f[t])
    fields[t] = cleanF(t, exOn[t] ? EX[t] : (S0.f && S0.f[t]) || BLANK[t])
  }
  let st = cleanSt(S0.st)
  let editing = null // key of the saved code loaded into the editor
  let showPass = false

  let stateT = 0
  function saveState() {
    clearTimeout(stateT)
    stateT = setTimeout(flushState, 400)
  }
  function flushState() {
    clearTimeout(stateT); stateT = 0
    try { ctx.setState?.({ type, f: fields, ex: { ...exOn }, st }) } catch {}
  }

  const isUrlish = (s) => /^[a-z][a-z0-9+.-]*:/i.test(s) || /^[^\s/]+\.[a-z]{2,}(?:[/?#:]\S*)?$/i.test(s)
  const normUrl = (s) => { s = s.trim(); if (!s) return ''; if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s; if (isUrlish(s)) return 'https://' + s; return s }
  const wEsc = (s) => s.replace(/([\\;,:"])/g, '\\$1')
  const vEsc = (s) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1')
  function payload(t, f) {
    if (t === 'link') return normUrl(f.url)
    if (t === 'wifi') {
      if (!f.ssid.trim()) return ''
      return f.sec === 'nopass' ? `WIFI:T:nopass;S:${wEsc(f.ssid)};${f.hidden ? 'H:true;' : ''};` : `WIFI:T:${f.sec};S:${wEsc(f.ssid)};P:${wEsc(f.pass)};${f.hidden ? 'H:true;' : ''};`
    }
    if (t === 'text') return f.text.trim() ? f.text : ''
    const name = f.name.trim(), phone = f.phone.trim(), email = f.email.trim(), org = f.org.trim()
    if (!name && !phone && !email) return ''
    const parts = name.split(/\s+/), last = parts.length > 1 ? parts.pop() : name, first = parts.length && name.includes(' ') ? parts.join(' ') : ''
    const L = ['BEGIN:VCARD', 'VERSION:3.0', `N:${vEsc(last)};${vEsc(first)};;;`, `FN:${vEsc(name || phone || email)}`]
    if (org) L.push(`ORG:${vEsc(org)}`)
    if (phone) L.push(`TEL;TYPE=CELL:${phone.replace(/[^\d+]/g, '')}`)
    if (email) L.push(`EMAIL:${vEsc(email)}`)
    L.push('END:VCARD')
    return L.join('\r\n')
  }
  const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, '') } catch { return '' } }
  function subline(t, f) {
    if (t === 'link') { const u = normUrl(f.url); return hostOf(u) || u.slice(0, 40) }
    if (t === 'wifi') return f.ssid.trim() ? `Network · ${f.ssid.trim()}` : ''
    if (t === 'contact') return f.name.trim() || f.phone.trim() || f.email.trim()
    return ''
  }
  const capText = (t, s) => (s.label.trim() || TYPES[t].cap)
  function suggestName(t, f) {
    if (t === 'link') return hostOf(normUrl(f.url)) || 'My link'
    if (t === 'wifi') return f.ssid.trim() || 'Wi-Fi'
    if (t === 'contact') return f.name.trim() || f.org.trim() || 'Contact'
    const s = f.text.trim().replace(/\s+/g, ' ')
    return s.length > 26 ? s.slice(0, 25) + '…' : s || 'Note'
  }
  const qrCache = new Map()
  function codeFor(t, f, ecc) {
    const pl = payload(t, f)
    if (!pl) return { pl, qr: null, bytes: 0, state: 'empty' }
    const key = ecc + '|' + pl
    let hit = qrCache.get(key)
    if (!hit) {
      const b = utf8(pl)
      const qr = qrEncode(b, ecc)
      hit = { pl, qr, bytes: b.length, state: qr ? 'ok' : 'long' }
      if (qrCache.size > 60) qrCache.clear()
      qrCache.set(key, hit)
    }
    return hit
  }

  // ───────────────────────── icons ─────────────────────────
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
    wifi: '<path d="M2.5 9.2a14 14 0 0 1 19 0"/><path d="M5.8 12.8a9 9 0 0 1 12.4 0"/><path d="M9.2 16.2a4 4 0 0 1 5.6 0"/><circle cx="12" cy="19.4" r="1.2" fill="currentColor" stroke="none"/>',
    text: '<path d="M5 6.5h14M5 11.5h14M5 16.5h8.5"/>',
    contact: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    dl: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19.5h14"/>',
    mark: '<path d="M7 4h10v16l-5-3.7L7 20z"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 4l16 16"/>',
    share: '<path d="M12 3.5v12M7.5 8L12 3.5 16.5 8"/><path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
    grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><path d="M14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5z"/>',
    retry: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/>'
  }
  const SHAPE_SVG = {
    square: '<svg viewBox="0 0 24 24" class="shp" aria-hidden="true"><rect x="3" y="3" width="8" height="8"/><rect x="13" y="3" width="8" height="8"/><rect x="3" y="13" width="8" height="8"/></svg>',
    rounded: '<svg viewBox="0 0 24 24" class="shp" aria-hidden="true"><path d="M7 3h10a4 4 0 0 1 4 4v0a4 4 0 0 1-4 4H11v6a4 4 0 0 1-8 0V7a4 4 0 0 1 4-4z"/></svg>',
    dots: '<svg viewBox="0 0 24 24" class="shp" aria-hidden="true"><circle cx="7" cy="7" r="4"/><circle cx="17" cy="7" r="4"/><circle cx="7" cy="17" r="4"/></svg>'
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'qm-app'
  app.innerHTML = `
<style>
#root.qm{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.qm>#qm-app{overflow:hidden!important;min-height:0}
#qm-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#qm-app *{box-sizing:border-box}
#root #qm-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .12s,background .2s,color .2s,opacity .2s}
#root #qm-app button:active{transform:scale(.96)}
#root #qm-app button:disabled{opacity:.42;pointer-events:none}
#root #qm-app svg,#root #qm-app canvas{max-height:none!important;max-width:none!important}
#qm-app .ic{width:20px;height:20px;flex:none}
#qm-app .mono{font-family:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:-.01em}
#qm-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px 24px}
#qm-app .hd{display:flex;align-items:flex-end;gap:12px;padding:2px 2px 12px}
#qm-app .hd .t{flex:1;min-width:0}
#qm-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--ac);white-space:nowrap}
#qm-app .eyebrow i{width:7px;height:7px;border-radius:2px;background:var(--ac);display:block}
#qm-app .ttl{display:block;margin-top:3px;font-size:clamp(22px,7vw,29px);line-height:1.08;font-weight:800;letter-spacing:-.028em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #qm-app .rbtn{height:44px;padding:0 14px 0 12px;border-radius:22px;display:flex;align-items:center;gap:7px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx);font-weight:750;font-size:14.5px;flex:none}
#qm-app .rbtn .ic{color:var(--ac)}
/* stage */
#qm-app .stage{position:relative;border-radius:28px;background:var(--stage);border:1px solid var(--stage-line);padding:22px 18px 14px;overflow:hidden;color:#f4f2ee;isolation:isolate}
#qm-app .stage::before{content:"";position:absolute;inset:0;z-index:-1;background:radial-gradient(circle at 50% 42%,rgba(255,107,44,.16),transparent 62%),radial-gradient(rgba(255,255,255,.07) 1px,transparent 1.2px) 0 0/14px 14px}
#qm-app .vf{position:relative;margin:0 auto;width:max-content;padding:16px}
#qm-app .vf b.cn{position:absolute;width:26px;height:26px;border:3px solid #ff6b2c;opacity:.95}
#qm-app .vf b.c1{left:0;top:0;border-right:0;border-bottom:0;border-top-left-radius:10px}
#qm-app .vf b.c2{right:0;top:0;border-left:0;border-bottom:0;border-top-right-radius:10px}
#qm-app .vf b.c3{left:0;bottom:0;border-right:0;border-top:0;border-bottom-left-radius:10px}
#qm-app .vf b.c4{right:0;bottom:0;border-left:0;border-top:0;border-bottom-right-radius:10px}
#qm-app .stk{position:relative;background:#fff;border-radius:20px;padding:4px 4px 0;box-shadow:0 18px 40px rgba(0,0,0,.45),0 2px 6px rgba(0,0,0,.25);overflow:hidden;color:#16171b}
#qm-app .stk canvas{display:block}
#qm-app .cap{text-align:center;padding:2px 8px 12px;min-height:12px}
#qm-app .cap b{display:block;font-size:15px;font-weight:800;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#qm-app .cap small{display:block;font-size:11.5px;color:#7a7770;font-weight:600;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#qm-app .cap.off b,#qm-app .cap.off small{display:none}
#qm-app .cap.off{padding:0 0 10px}
#qm-app .scan{position:absolute;left:0;right:0;top:-30%;height:26%;pointer-events:none;opacity:0;background:linear-gradient(to bottom,rgba(255,107,44,0),rgba(255,107,44,.20) 82%,rgba(255,107,44,.85) 97%,rgba(255,107,44,0))}
#qm-app .scan.go{animation:qm-scan 1s cubic-bezier(.45,.05,.4,1) forwards}
@keyframes qm-scan{0%{top:-30%;opacity:0}12%{opacity:1}88%{opacity:1}100%{top:104%;opacity:0}}
#qm-app .ov{position:absolute;inset:4px 4px auto;display:none;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:16px;color:#3c3a36;background:rgba(255,255,255,.72);border-radius:12px;-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
#qm-app .ov.on{display:flex}
#qm-app .ov b{font-size:15.5px;font-weight:800;line-height:1.25}
#qm-app .ov small{font-size:12.5px;color:#7a7770;margin-top:4px;font-weight:600;line-height:1.3;white-space:normal}
#qm-app .ov.bad b{color:#c2410c}
#qm-app .meta{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:6px;font-size:11.5px;color:rgba(244,242,238,.6);white-space:nowrap;min-height:20px}
#qm-app .meta i{width:6px;height:6px;border-radius:50%;background:#3ddc97;box-shadow:0 0 0 3px rgba(61,220,151,.18);display:block;flex:none}
#qm-app .meta.off i{background:#8a877f;box-shadow:none}
#qm-app .meta.bad i{background:#ff6b2c;box-shadow:0 0 0 3px rgba(255,107,44,.2)}
#root #qm-app .exb{position:relative;margin:-10px auto 4px;width:max-content;z-index:2;height:30px;padding:0 4px 0 10px;border-radius:15px;background:rgba(255,107,44,.16);color:#ffb08a;font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;display:none;align-items:center;gap:6px}
#root #qm-app .exb.on{display:flex}
#root #qm-app.compact .exb{display:none}
#qm-app .exb u{text-decoration:none;letter-spacing:0;text-transform:none;font-size:12.5px;background:rgba(255,255,255,.14);color:#fff;border-radius:11px;padding:3px 9px}
/* tabs */
#qm-app .tabs{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:14px;padding:4px;border-radius:20px;background:var(--sf2)}
#root #qm-app .tab{height:54px;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:12.5px;font-weight:750;color:var(--mu)}
#root #qm-app .tab .ic{width:21px;height:21px}
#root #qm-app .tab.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#root #qm-app .tab.on .ic{color:var(--ac)}
/* cards + fields */
#qm-app .card{background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:22px;margin-top:12px}
#qm-app .form{padding:14px 14px 12px}
#qm-app .fl{display:block;font-size:12px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);margin:12px 4px 6px}
#qm-app .fl:first-child{margin-top:2px}
#qm-app .fw{position:relative;display:flex;align-items:center}
#qm-app input.in,#qm-app textarea.in{width:100%;min-width:0;height:50px;border:1.5px solid transparent;border-radius:14px;padding:0 14px;background:var(--sf2);color:var(--tx);font:inherit;font-size:16px!important;font-weight:600;outline:0;user-select:text;-webkit-user-select:text;transition:border-color .2s,background .2s}
#qm-app .fw input.in{padding-right:48px}
#qm-app textarea.in{height:112px;padding:12px 14px;line-height:1.4;resize:none;display:block}
#qm-app input.in:focus,#qm-app textarea.in:focus{border-color:var(--ac);background:var(--sf)}
#qm-app .in::placeholder{color:var(--mu);opacity:.65;font-weight:500}
#root #qm-app .ib{position:absolute;right:3px;top:3px;width:44px;height:44px;border-radius:12px;display:grid;place-items:center;color:var(--mu)}
#root #qm-app .ib .ic{width:19px;height:19px}
#qm-app .two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#qm-app .hint{display:flex;gap:8px;align-items:flex-start;margin:10px 4px 0;font-size:13px;color:var(--mu);font-weight:550;line-height:1.35}
#qm-app .hint>span{min-width:0}
#qm-app .hint b{color:var(--tx);font-weight:700}
#qm-app .hint b.u{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#qm-app .hint.warn{color:var(--warn)}
#qm-app .seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:3px;padding:3px;border-radius:15px;background:var(--sf2)}
#root #qm-app .seg button{height:42px;border-radius:12px;font-size:14px;font-weight:750;color:var(--mu);display:flex;align-items:center;justify-content:center;gap:6px}
#root #qm-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.13)}
#qm-app .swrow{display:flex;align-items:center;gap:12px;min-height:52px;margin-top:6px;padding:0 4px}
#qm-app .swrow>div{flex:1;min-width:0}
#qm-app .swrow b{display:block;font-size:15px;font-weight:700}
#qm-app .swrow small{display:block;font-size:12.5px;color:var(--mu);font-weight:550}
#root #qm-app .sw{width:52px;height:32px;border-radius:16px;background:var(--sf2);position:relative;flex:none;transition:background .2s}
#qm-app .sw::after{content:"";position:absolute;left:3px;top:3px;width:26px;height:26px;border-radius:13px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .22s cubic-bezier(.2,.8,.2,1)}
#root #qm-app .sw.on{background:var(--ac)}
#qm-app .sw.on::after{transform:translateX(20px)}
#qm-app .capm{display:flex;align-items:center;gap:10px;margin:12px 4px 0;font-size:12px;color:var(--mu);font-weight:650;white-space:nowrap}
#qm-app .capm .bar{flex:1;height:6px;border-radius:3px;background:var(--sf2);overflow:hidden}
#qm-app .capm .bar i{display:block;height:100%;width:0;border-radius:3px;background:var(--ok);transition:width .3s,background .3s}
#qm-app .capm.mid .bar i{background:var(--warn)}
#qm-app .capm.full .bar i{background:var(--bad)}
#qm-app .capm.full{color:var(--bad)}
/* style */
#qm-app .row-l{display:flex;align-items:center;justify-content:space-between;margin:22px 4px 0;gap:10px;min-height:28px}
#qm-app .row-l h2{margin:0;font-size:13px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#root #qm-app .row-l button{font-size:13.5px;font-weight:750;color:var(--ac);padding:6px 2px;min-height:32px}
#qm-app .sty{padding:6px 14px 14px}
#qm-app .sty .fl{margin-top:14px}
#qm-app .inks{display:flex;justify-content:space-between;gap:4px;padding:0 2px}
#root #qm-app .ink{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;flex:none}
#qm-app .ink i{width:32px;height:32px;border-radius:16px;display:grid;place-items:center;background:var(--c);color:#fff;box-shadow:inset 0 -2px 0 rgba(0,0,0,.18);transition:transform .2s cubic-bezier(.3,1.6,.5,1)}
#qm-app .ink i .ic{width:17px;height:17px;opacity:0;transition:opacity .15s}
#qm-app .ink i{outline:1px solid var(--hair);outline-offset:-1px}
#qm-app .ink.on i{transform:scale(1.12);box-shadow:0 0 0 3px var(--sf),0 0 0 5px var(--tx)}
#qm-app .ink.on i .ic{opacity:1}
#qm-app .shp{width:18px;height:18px;fill:currentColor}
#root #qm-app .seg.ecc button{flex-direction:column;gap:0;height:46px;line-height:1.1}
#qm-app .seg.ecc small{font-size:10.5px;font-weight:700;opacity:.75}
#qm-app .edesc{margin:8px 4px 0;font-size:12.5px;color:var(--mu);font-weight:550}
#qm-app .edesc b{color:var(--tx)}
#qm-app .labin{margin-top:6px}
/* library */
#qm-app .lib{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px}
#root #qm-app .lc{position:relative;display:block;width:100%;text-align:left;background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:20px;padding:8px 8px 10px;white-space:normal}
#qm-app .lc .pp{background:#fff;border-radius:14px;aspect-ratio:1/1;display:grid;place-items:center;border:1px solid var(--hair)}
#qm-app .lc canvas{display:block;width:84%;height:auto;aspect-ratio:1/1}
#qm-app .lc .lt{display:flex;align-items:center;gap:4px;margin:9px 0 0 4px;min-width:0}
#qm-app .lc .ln{flex:1;min-width:0}
#qm-app .lc b{display:block;font-size:14.5px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#qm-app .lc small{display:flex;align-items:center;gap:5px;margin:1px 0 0;font-size:12px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden}
#qm-app .lc small .ic{width:13px;height:13px;color:var(--ac)}
#qm-app .lc small span{overflow:hidden;text-overflow:ellipsis}
#qm-app .lc .tag{flex:none;padding:2px 6px;border-radius:6px;background:var(--ac-soft);color:var(--ac);font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}
#root #qm-app .lc.cur{box-shadow:0 0 0 2px var(--ac),var(--shadow)}
#root #qm-app .del{flex:none;width:32px;height:32px;margin-right:-2px;border-radius:16px;display:grid;place-items:center;background:var(--sf2);color:var(--mu)}
#root #qm-app .del .ic{width:15px;height:15px}
#qm-app.stag .lc{opacity:0;animation:qm-in .42s cubic-bezier(.2,.8,.2,1) forwards;animation-delay:calc(var(--i,0) * 55ms)}
@keyframes qm-in{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:none}}
#qm-app .sk{height:178px;border-radius:20px;background:linear-gradient(100deg,var(--sf) 30%,var(--sf2) 50%,var(--sf) 70%) 0 0/300% 100%;animation:qm-sh 1.3s linear infinite}
@keyframes qm-sh{from{background-position:100% 0}to{background-position:0 0}}
#qm-app .empty{grid-column:1/-1;text-align:center;padding:22px 18px;border-radius:20px;border:1.5px dashed var(--hair);color:var(--mu);font-size:14px;font-weight:600}
#qm-app .empty b{display:block;color:var(--tx);font-size:15.5px;font-weight:800;margin-bottom:4px}
#root #qm-app .empty button,#root #qm-app .errc button{margin-top:12px;height:40px;padding:0 16px;border-radius:20px;background:var(--ac-soft);color:var(--ac);font-weight:800;font-size:14px;display:inline-flex;align-items:center;gap:6px}
#qm-app .errc{grid-column:1/-1;padding:16px 18px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14px;color:var(--mu);font-weight:600}
#qm-app .errc b{display:block;color:var(--bad);font-weight:800;margin-bottom:2px}
#qm-app .foot{margin:18px 0 4px;text-align:center;font-size:12.5px;color:var(--mu);font-weight:600}
/* action bar */
#qm-app .bar2{flex:none;display:flex;gap:10px;padding:10px 16px max(12px,env(safe-area-inset-bottom));background:var(--bg);border-top:1px solid var(--hair)}
#root #qm-app .bar2 button{height:52px;border-radius:18px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:16px;font-weight:800}
#root #qm-app .bar2 .sec{padding:0 18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx)}
#root #qm-app .bar2 .sec .ic{color:var(--ac)}
#root #qm-app .bar2 .pri{flex:1;background:var(--ac);color:var(--ac-ink);box-shadow:0 8px 20px color-mix(in srgb,var(--ac) 30%,transparent)}
/* compact card */
#qm-app.compact .hd,#qm-app.compact .tabs,#qm-app.compact .card,#qm-app.compact .row-l,#qm-app.compact .lib,#qm-app.compact .foot,#qm-app.compact .bar2{display:none}
#qm-app.compact .scroll{padding:8px;overflow:hidden}
#qm-app.compact .stage{height:100%;display:flex;flex-direction:column;justify-content:center;padding:6px 10px 8px;border-radius:22px}
#qm-app.compact .vf{padding:10px}
#qm-app.compact .vf b.cn{width:20px;height:20px;border-width:2.5px}
#qm-app.compact .meta{margin-top:2px}
/* sheet */
#qm-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #qm-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#qm-app .layer.show{display:block}
#qm-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#qm-app .layer.open .scrim{opacity:1}
#root #qm-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:92%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:28px 28px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#root #qm-app .layer.open .panel{transform:translateY(0)}
#root #qm-app .panel.drag{transition:none}
#qm-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#qm-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#qm-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain}
#qm-app .shd{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
#qm-app .shd b{font-size:20px;font-weight:800;letter-spacing:-.02em}
#root #qm-app .shd button{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;background:var(--sf2);color:var(--mu)}
#qm-app .pv{display:grid;place-items:center;padding:14px;border-radius:22px;background:var(--stage);margin-top:4px}
#qm-app .pv img{display:block;width:min(52vw,200px);height:auto;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.4);-webkit-touch-callout:default;user-select:auto;-webkit-user-select:auto}
#qm-app .shint{margin:12px 2px 0;font-size:13.5px;color:var(--mu);font-weight:550;text-align:center;line-height:1.4}
#qm-app .shint b{color:var(--tx)}
#qm-app .spec{margin:6px 0 0;text-align:center;font-size:11.5px;color:var(--mu)}
#qm-app .sact{display:flex;gap:10px;margin-top:16px}
#qm-app .sact.col{flex-direction:column;gap:8px}
#root #qm-app .sact.col button{flex:none;width:100%}
#root #qm-app .sact button{flex:1;height:52px;border-radius:17px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:16px;font-weight:800;background:var(--sf2);color:var(--tx)}
#root #qm-app .sact button.p{background:var(--ac);color:var(--ac-ink)}
#qm-app .sizes{margin-top:12px}
/* toast */
#qm-app .toast{position:absolute;left:50%;bottom:86px;z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:46px;border-radius:23px;background:#1d1e22;color:#f4f2ee;font-size:14px;font-weight:650;border:var(--border);box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#qm-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#qm-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:8px}
#root #qm-app .toast button{height:32px;padding:0 14px;border-radius:16px;background:rgba(255,255,255,.12);color:#ff9a6b;font-weight:800}
@media (prefers-reduced-motion: reduce){#qm-app *{animation:none!important;transition:none!important}#qm-app.stag .lc{opacity:1}}
</style>
<div class="scroll">
  <header class="hd"><div class="t"><div class="eyebrow"><i></i>QR Maker</div><div class="ttl" data-ttl></div></div>
    <button class="rbtn" data-act="tolib" aria-label="Saved codes">${ic(I.grid)}<span data-cnt>Saved</span></button></header>
  <section class="stage" aria-label="QR code preview">
    <button class="exb" data-act="clear-ex">Example <u>Clear</u></button>
    <div class="vf"><b class="cn c1"></b><b class="cn c2"></b><b class="cn c3"></b><b class="cn c4"></b>
      <div class="stk"><canvas class="qrc" aria-label="QR code"></canvas><div class="ov"><b></b><small></small></div><div class="cap"><b></b><small></small></div><div class="scan"></div></div>
    </div>
    <div class="meta mono"><i></i><span data-meta></span></div>
  </section>
  <nav class="tabs" role="tablist">${Object.keys(TYPES).map((t) => `<button class="tab" role="tab" data-tab="${t}">${ic(I[t])}${TYPES[t].label}</button>`).join('')}</nav>
  <div class="card form" data-form></div>
  <div class="row-l"><h2>Style</h2></div>
  <div class="card sty" data-sty></div>
  <div class="row-l" data-libhd><h2>Saved codes</h2><button data-act="hide-ex" hidden>Remove examples</button></div>
  <div class="lib" data-lib></div>
  <div class="foot">Codes are drawn on your device. Saved codes stay private to your account.</div>
</div>
<div class="bar2"><button class="sec" data-act="save">${ic(I.mark)}Save</button><button class="pri" data-act="export">${ic(I.dl)}Save image</button></div>
<div class="layer"><div class="scrim"></div><div class="panel" role="dialog" aria-modal="true"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button>Undo</button></div>`
  root.appendChild(app)
  applyVars()
  const $ = (s) => app.querySelector(s)
  const scrollEl = $('.scroll'), stage = $('.stage'), qrc = $('.qrc'), ov = $('.ov'), capEl = $('.cap'), scanEl = $('.scan')
  const formEl = $('[data-form]'), styEl = $('[data-sty]'), libEl = $('[data-lib]')
  const layer = $('.layer'), panel = $('.panel'), sbody = $('.sbody'), grab = $('.grab'), toastEl = $('.toast')
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); drawLib() }) || (() => {}))

  // ───────────────────────── the editor ─────────────────────────
  const F = () => fields[type]
  function renderForm() {
    const f = F()
    let h = ''
    if (type === 'link') {
      h = `<label class="fl" for="qm-url">Web address</label>
<div class="fw"><input class="in" id="qm-url" data-f="url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" placeholder="example.com/page" value="${esc(f.url)}">${clearBtn('url', f.url)}</div>
<div class="hint" data-hint></div>`
    } else if (type === 'wifi') {
      h = `<label class="fl" for="qm-ssid">Network name</label>
<div class="fw"><input class="in" id="qm-ssid" data-f="ssid" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="next" placeholder="Wi-Fi name (SSID)" value="${esc(f.ssid)}">${clearBtn('ssid', f.ssid)}</div>
<div class="fl">Security</div>
<div class="seg" data-seg="sec">${Object.keys(SECS).map((k) => `<button data-sec="${k}" class="${f.sec === k ? 'on' : ''}">${SECS[k]}</button>`).join('')}</div>
${f.sec === 'nopass' ? '' : `<label class="fl" for="qm-pass">Password</label>
<div class="fw"><input class="in" id="qm-pass" data-f="pass" type="${showPass ? 'text' : 'password'}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" placeholder="Network password" value="${esc(f.pass)}"><button class="ib" data-act="eye" aria-label="${showPass ? 'Hide' : 'Show'} password">${ic(showPass ? I.eyeOff : I.eye)}</button></div>`}
<div class="swrow"><div><b>Hidden network</b><small>The name isn’t broadcast</small></div><button class="sw${f.hidden ? ' on' : ''}" data-act="hidden" role="switch" aria-checked="${f.hidden}" aria-label="Hidden network"></button></div>
<div class="hint" data-hint></div>`
    } else if (type === 'text') {
      h = `<label class="fl" for="qm-text">Message</label>
<textarea class="in" id="qm-text" data-f="text" placeholder="Anything — a note, a code, a poem…">${esc(f.text)}</textarea>`
    } else {
      h = `<label class="fl" for="qm-name">Full name</label>
<div class="fw"><input class="in" id="qm-name" data-f="name" autocomplete="off" autocapitalize="words" enterkeyhint="next" placeholder="First and last name" value="${esc(f.name)}">${clearBtn('name', f.name)}</div>
<div class="fl">Phone</div><input class="in" data-f="phone" type="tel" inputmode="tel" autocomplete="off" enterkeyhint="next" placeholder="+1 555 010 0000" value="${esc(f.phone)}">
<div class="fl">Email</div><input class="in" data-f="email" type="email" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="next" placeholder="name@example.com" value="${esc(f.email)}">
<div class="fl">Company</div><input class="in" data-f="org" autocomplete="off" enterkeyhint="done" placeholder="Optional" value="${esc(f.org)}">
<div class="hint" data-hint></div>`
    }
    h += `<div class="capm" data-capm><span data-capt></span><div class="bar"><i></i></div></div>`
    formEl.innerHTML = h
    updateHints()
  }
  const clearBtn = (k, v) => `<button class="ib" data-clear="${k}" aria-label="Clear"${v ? '' : ' hidden'}>${ic(I.x)}</button>`
  function updateHints() {
    const f = F(), hint = formEl.querySelector('[data-hint]')
    if (hint) {
      let h = '', warn = false
      if (type === 'link') {
        const u = normUrl(f.url)
        if (!u) h = 'Paste or type any web address — <b>https://</b> is added for you.'
        else if (isUrlish(f.url.trim())) h = `<span style="flex:none">Opens</span><span><b class="u">${esc(u)}</b></span>`
        else { h = 'That isn’t a web address — it will be encoded as plain text.'; warn = true }
      } else if (type === 'wifi') {
        if (!f.ssid.trim()) h = 'Enter the network name to make a code.'
        else if (f.sec !== 'nopass' && !f.pass) { h = 'No password yet — choose <b>Open</b> if the network has none.'; warn = true }
        else h = 'Guests point their camera and join in one tap — no typing the password.'
      } else if (type === 'contact') h = 'Opens as a contact card (vCard) on iPhone and Android.'
      hint.innerHTML = h.startsWith('<span') ? h : `<span>${h}</span>`
      hint.classList.toggle('warn', warn)
    }
    formEl.querySelectorAll('[data-clear]').forEach((b) => { b.hidden = !f[b.dataset.clear] })
  }
  function renderStyle() {
    const ed = ECCS[st.ecc]
    styEl.innerHTML = `<div class="fl">Ink</div>
<div class="inks">${INKS.map((k) => `<button class="ink${st.ink === k.id ? ' on' : ''}" data-ink="${k.id}" aria-label="${k.name}" style="--c:${k.c}"><i>${ic(I.check)}</i></button>`).join('')}</div>
<div class="fl">Modules</div>
<div class="seg">${SHAPES.map((s) => `<button data-shape="${s}" class="${st.shape === s ? 'on' : ''}">${SHAPE_SVG[s]}${s[0].toUpperCase() + s.slice(1)}</button>`).join('')}</div>
${st.shape === 'dots' ? '<div class="edesc">Dots look lovely in print — <b>Square</b> scans fastest on older phones.</div>' : ''}
<div class="fl">Error correction</div>
<div class="seg ecc">${Object.keys(ECCS).map((k) => `<button data-ecc="${k}" class="${st.ecc === k ? 'on' : ''}">${k}<small>${ECCS[k][0]}</small></button>`).join('')}</div>
<div class="edesc"><b>${ed[1]}</b> — ${ed[2]}.</div>
<div class="swrow"><div><b>Label under the code</b><small>Printed on the sticker and the image</small></div><button class="sw${st.lab ? ' on' : ''}" data-act="lab" role="switch" aria-checked="${st.lab}" aria-label="Label under the code"></button></div>
${st.lab ? `<div class="fw labin"><input class="in" data-st="label" maxlength="40" autocomplete="off" enterkeyhint="done" placeholder="${esc(TYPES[type].cap)}" value="${esc(st.label)}">${st.label ? `<button class="ib" data-act="clear-label" aria-label="Reset label">${ic(I.x)}</button>` : ''}</div>` : ''}`
  }
  function renderHead() {
    $('[data-ttl]').textContent = TYPES[type].title
    app.querySelectorAll('[data-tab]').forEach((b) => { const on = b.dataset.tab === type; b.classList.toggle('on', on); b.setAttribute('aria-selected', on) })
  }

  // ───────────────────────── the sticker ─────────────────────────
  let cur = { state: 'empty', qr: null, bytes: 0, pl: '' }
  let qs = 220
  function layout() {
    const compact = root.clientHeight > 0 && root.clientHeight < 520
    app.classList.toggle('compact', compact)
    const w = stage.clientWidth || 358
    if (compact) {
      const h = root.clientHeight
      qs = Math.round(Math.max(96, Math.min(w * 0.6, h - (st.lab ? 128 : 92))))
    } else qs = Math.round(Math.max(160, Math.min(w * 0.64, 260)))
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    qrc.style.width = qs + 'px'; qrc.style.height = qs + 'px'
    qrc.width = Math.round(qs * dpr); qrc.height = Math.round(qs * dpr)
    capEl.style.maxWidth = qs + 20 + 'px'
    ov.style.height = qs + 'px'
    drawStage(1)
  }
  function drawGhost(g, px) {
    const n = 25, c = px / (n + 5)
    g.save(); g.translate(c * 2.5, c * 2.5)
    g.fillStyle = '#ecebe7'
    let s = 7
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if ((x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9)) continue
      s = (s * 9301 + 49297) % 233280
      if (s / 233280 < 0.45) { g.beginPath(); g.arc((x + 0.5) * c, (y + 0.5) * c, c * 0.36, 0, Math.PI * 2); g.fill() }
    }
    g.lineWidth = c
    g.strokeStyle = '#dedcd6'
    for (const [fx, fy] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      g.strokeRect((fx + 0.5) * c, (fy + 0.5) * c, 6 * c, 6 * c)
      g.fillStyle = '#dedcd6'; g.fillRect((fx + 2) * c, (fy + 2) * c, 3 * c, 3 * c); g.fillStyle = '#ecebe7'
    }
    g.restore()
  }
  function drawStage(p) {
    const g = qrc.getContext('2d'); if (!g) return
    const px = qrc.width
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, px, px)
    if (cur.state === 'ok') {
      // a 2.5-module quiet zone inside the paper (plus the sticker's own padding) so phones lock on fast
      const qz = (px * 2.5) / (cur.qr.n + 5)
      drawCode(g, cur.qr, qz, qz, px - qz * 2, inkOf(st.ink), st.shape, p)
    } else drawGhost(g, px)
  }
  let raf = 0, anim = null, animT = 0
  function loop(now) {
    if (!anim || ctx.paused || dead) { anim = null; raf = 0; drawStage(1); return }
    const p = Math.min(1, (now - anim.t0) / anim.dur)
    drawStage(1 - Math.pow(1 - p, 3))
    if (p >= 1) { anim = null; raf = 0; return }
    raf = requestAnimationFrame(loop)
  }
  function reveal() {
    if (cur.state !== 'ok') return
    if (!reduced) { scanEl.classList.remove('go'); void scanEl.offsetWidth; scanEl.classList.add('go') }
    if (reduced || ctx.paused) { drawStage(1); return }
    anim = { t0: performance.now(), dur: 620 }
    drawStage(0)
    if (!raf) raf = requestAnimationFrame(loop)
    clearTimeout(animT)
    animT = setTimeout(() => { if (anim) { anim = null; cancelAnimationFrame(raf); raf = 0; drawStage(1) } }, 1400)
  }
  scanEl.addEventListener('animationend', () => scanEl.classList.remove('go'))
  cleanups.push(() => { cancelAnimationFrame(raf); clearTimeout(animT) })

  function regen(animate) {
    cur = codeFor(type, F(), st.ecc)
    const ok = cur.state === 'ok'
    ov.classList.toggle('on', !ok)
    ov.classList.toggle('bad', cur.state === 'long')
    if (cur.state === 'empty') {
      ov.querySelector('b').textContent = { link: 'Type a web address', wifi: 'Add your network name', text: 'Write a message', contact: 'Add a name, phone or email' }[type]
      ov.querySelector('small').textContent = 'Your code appears here as you type.'
    } else if (cur.state === 'long') {
      ov.querySelector('b').textContent = 'Too long for one QR code'
      ov.querySelector('small').textContent = (st.ecc === 'L' || cur.bytes > qrMaxBytes('L')) ? `Keep it under ${nf.format(qrMaxBytes('L'))} bytes.` : 'Shorten it, or switch error correction to L.'
    }
    capEl.classList.toggle('off', !st.lab)
    capEl.querySelector('b').textContent = capText(type, st)
    capEl.querySelector('small').textContent = subline(type, F())
    capEl.querySelector('b').style.color = inkOf(st.ink)
    const meta = $('.meta')
    meta.classList.toggle('off', cur.state === 'empty'); meta.classList.toggle('bad', cur.state === 'long')
    $('[data-meta]').textContent = ok ? `V${cur.qr.ver} · ${cur.qr.n}×${cur.qr.n} · ECC ${st.ecc} · ${nf.format(cur.bytes)} B` : cur.state === 'long' ? `${nf.format(cur.bytes)} B · over the limit` : 'Waiting for content'
    $('.exb').classList.toggle('on', exOn[type] && ok)
    // capacity meter
    const max = qrMaxBytes(st.ecc), capm = formEl.querySelector('[data-capm]')
    if (capm) {
      const r = cur.bytes / max
      capm.classList.toggle('mid', r > 0.6 && r <= 1); capm.classList.toggle('full', r > 1)
      capm.querySelector('i').style.width = Math.min(100, Math.max(cur.bytes ? 2 : 0, r * 100)) + '%'
      capm.querySelector('[data-capt]').textContent = `${nf.format(cur.bytes)} / ${nf.format(max)} bytes`
    }
    app.querySelector('[data-act=export]').disabled = !ok
    app.querySelector('[data-act=save]').disabled = !ok
    if (animate && ok) reveal()
    else { if (anim) { anim = null; cancelAnimationFrame(raf); raf = 0 } drawStage(1) }
    markCurrent()
  }

  function setType(t) {
    if (t === type) return
    type = t; showPass = false; editing = null
    renderHead(); renderForm(); renderStyle(); regen(true); saveState()
  }
  function clearExample() {
    exOn[type] = false
    fields[type] = cleanF(type, BLANK[type])
    editing = null
    renderForm(); regen(false); saveState()
    setTimeout(() => { try { formEl.querySelector('input,textarea')?.focus({ preventScroll: true }) } catch {} }, 60)
  }

  formEl.addEventListener('input', (e) => {
    const k = e.target.dataset?.f; if (!k) return
    fields[type][k] = e.target.value
    exOn[type] = false
    updateHints(); regen(false); saveState()
  })
  styEl.addEventListener('input', (e) => {
    if (e.target.dataset?.st !== 'label') return
    st.label = e.target.value.slice(0, 40)
    regen(false); saveState()
  })
  app.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return
    if (sheet && e.target.dataset.f === 'name' && layer.contains(e.target)) { e.preventDefault(); doSave(false); return }
    const ins = [...formEl.querySelectorAll('input')], i = ins.indexOf(e.target)
    if (i >= 0 && i < ins.length - 1) { e.preventDefault(); ins[i + 1].focus() } else { e.preventDefault(); e.target.blur() }
  })

  // ───────────────────────── library ─────────────────────────
  const own = new Map()
  let libState = 'loading', libErr = '', exHidden = false, stagger = true
  const libItems = () => [...[...own.entries()].sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).map(([key, v]) => ({ ...v, key })), ...(exHidden ? [] : EXAMPLES.map((x) => ({ ...x, key: x.id })))]
  function renderLib() {
    const cnt = own.size
    $('[data-cnt]').textContent = cnt ? `${cnt} saved` : 'Saved'
    const hideBtn = $('[data-act=hide-ex]')
    hideBtn.hidden = exHidden || libState !== 'ok'
    if (libState === 'loading') { libEl.innerHTML = '<div class="sk"></div><div class="sk"></div>'; return }
    if (libState === 'error') {
      libEl.innerHTML = `<div class="errc"><b>Couldn’t load your saved codes</b>${esc(libErr)}<br><button data-act="retry">${ic(I.retry)}Retry</button></div>`
      return
    }
    const items = libItems()
    if (!items.length) {
      libEl.innerHTML = `<div class="empty"><b>Nothing saved yet</b>Tap <b style="display:inline;color:var(--ac)">Save</b> below to keep this code — Wi-Fi, links and contact cards you hand out often.<br><button data-act="show-ex">Show examples</button></div>`
      return
    }
    app.classList.toggle('stag', stagger && !reduced)
    stagger = false
    libEl.innerHTML = items.map((it, i) => `<button class="lc" data-lib="${esc(it.key)}" style="--i:${i}">
<div class="pp"><canvas data-mini="${esc(it.key)}"></canvas></div>
<div class="lt"><div class="ln"><b>${esc(it.name)}</b><small>${it.ex ? '<span class="tag">Example</span>' : ic(I[it.type])}<span>${esc(libLine(it))}</span></small></div>${it.ex ? '' : `<span class="del" data-del="${esc(it.key)}" role="button" aria-label="Delete ${esc(it.name)}">${ic(I.x)}</span>`}</div></button>`).join('')
    setTimeout(() => app.classList.remove('stag'), 900)
    drawLib()
    markCurrent()
  }
  function libLine(it) {
    const f = it.f
    if (it.type === 'wifi') return f.sec === 'nopass' ? 'Open Wi-Fi' : `Wi-Fi · ${f.sec}`
    if (it.type === 'link') return hostOf(normUrl(f.url)) || 'Link'
    if (it.type === 'contact') return f.org || f.phone || 'Contact card'
    if (it.at) return 'Note · ' + fmtDay.format(new Date(it.at))
    return 'Note'
  }
  function drawLib() {
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    const items = new Map(libItems().map((x) => [x.key, x]))
    libEl.querySelectorAll('canvas[data-mini]').forEach((cv) => {
      const it = items.get(cv.dataset.mini); if (!it) return
      const css = cv.clientWidth || 120
      const px = Math.round(css * dpr)
      if (cv.width !== px) { cv.width = px; cv.height = px }
      const g = cv.getContext('2d'); if (!g) return
      g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#fff'; g.fillRect(0, 0, px, px)
      const c = codeFor(it.type, it.f, it.st.ecc)
      if (c.state === 'ok') { const qz = (px * 1.5) / (c.qr.n + 3); drawCode(g, c.qr, qz, qz, px - qz * 2, inkOf(it.st.ink), it.st.shape, 1) }
      else drawGhost(g, px)
    })
  }
  function markCurrent() {
    libEl.querySelectorAll('.lc').forEach((el) => el.classList.toggle('cur', !!editing && el.dataset.lib === editing))
  }
  async function loadLib() {
    libState = 'loading'; renderLib()
    try {
      const rows = await ctx.store.list()
      if (dead) return
      own.clear()
      for (const r of rows || []) {
        if (!r || typeof r.key !== 'string') continue
        if (r.key === 'meta') { exHidden = !!(r.value && r.value.examplesHidden); continue }
        const v = r.value
        if (r.key.startsWith('qr:') && v && typeof v === 'object' && TYPES[v.type]) own.set(r.key, { id: r.key.slice(3), name: str(v.name, 40) || 'Untitled', type: v.type, f: cleanF(v.type, v.f), st: cleanSt(v.st), at: Number(v.at) || r.updatedAt || 0 })
      }
      libState = 'ok'
    } catch (e) {
      libState = 'error'; libErr = (e && e.message) || 'The connection dropped.'
    }
    if (!dead) renderLib()
  }
  function loadItem(key) {
    const it = libItems().find((x) => x.key === key); if (!it) return
    type = it.type
    fields[type] = cleanF(type, it.f)
    exOn[type] = false
    st = cleanSt(it.st)
    editing = it.ex ? null : key
    showPass = false
    renderHead(); renderForm(); renderStyle(); regen(true); saveState()
    scrollEl.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
    toast(it.ex ? `Example “${it.name}” loaded — make it yours` : `Editing “${it.name}”`)
  }
  async function deleteItem(key) {
    const it = own.get(key); if (!it) return
    own.delete(key)
    if (editing === key) editing = null
    renderLib()
    let ok = true
    try { await ctx.store.delete(key) } catch { ok = false }
    if (!ok) { own.set(key, it); renderLib(); toast('Couldn’t delete — check your connection'); return }
    toast(`Deleted “${it.name}”`, async () => {
      own.set(key, it); renderLib()
      try { await ctx.store.put(key, { name: it.name, type: it.type, f: it.f, st: it.st, at: it.at }) } catch { own.delete(key); renderLib(); toast('Couldn’t restore it') }
    })
  }
  async function setExHidden(v) {
    const prev = exHidden
    exHidden = v; stagger = !v; renderLib()
    try { await ctx.store.put('meta', { examplesHidden: v }) } catch { exHidden = prev; renderLib(); toast('Couldn’t update — check your connection'); return }
    if (v) toast('Examples removed', () => setExHidden(false))
  }

  // ───────────────────────── sheets ─────────────────────────
  let sheet = null
  function openSheet(kind, html, data = {}) {
    sheet = { kind, ...data }
    sbody.innerHTML = html
    sbody.scrollTop = 0
    panel.style.transform = ''
    layer.classList.add('show')
    requestAnimationFrame(() => requestAnimationFrame(() => layer.classList.add('open')))
    setTimeout(() => layer.classList.add('open'), 60)
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    try { document.activeElement?.blur?.() } catch {}
    layer.classList.remove('open')
    panel.style.transform = ''
    const k = sheet; sheet = null
    if (k && k.url) setTimeout(() => { try { URL.revokeObjectURL(k.url) } catch {} }, 1000)
    setTimeout(() => { if (!sheet) { layer.classList.remove('show'); sbody.innerHTML = '' } }, 320)
  }
  const head = (t) => `<div class="shd"><b>${t}</b><button data-s="close" aria-label="Close">${ic(I.x)}</button></div>`

  function openSave() {
    if (cur.state !== 'ok') return
    const ed = editing && own.get(editing)
    const name = ed ? ed.name : suggestName(type, F())
    openSheet('save', `${head(ed ? 'Update saved code' : 'Save to your codes')}
<label class="fl" for="qm-nm">Name</label><input class="in" id="qm-nm" data-f="name" maxlength="40" autocomplete="off" enterkeyhint="done" placeholder="Name this code" value="${esc(name)}">
<div class="shint" style="text-align:left">Saved privately to your account with its style, ready to show or print again.</div>
<div class="sact">${ed ? '<button data-s="save-new">Save as new</button>' : ''}<button class="p" data-s="save">${ic(I.check)}${ed ? 'Update' : 'Save'}</button></div>`)
    if (!coarse) setTimeout(() => { try { sbody.querySelector('#qm-nm')?.select() } catch {} }, 350)
  }
  async function doSave(asNew) {
    if (!sheet || cur.state !== 'ok') return
    const name = (sbody.querySelector('#qm-nm')?.value || '').trim().slice(0, 40) || suggestName(type, F())
    const key = !asNew && editing && own.has(editing) ? editing : 'qr:' + uid()
    const rec = { name, type, f: cleanF(type, F()), st: { ...st }, at: Date.now() }
    const prev = own.get(key)
    own.set(key, { ...rec, id: key.slice(3) })
    editing = key
    closeSheet(); stagger = !prev; renderLib()
    try { await ctx.store.put(key, rec) } catch {
      if (prev) own.set(key, prev); else own.delete(key)
      if (!prev) editing = null
      renderLib(); toast('Couldn’t save — check your connection'); return
    }
    toast(prev ? `Updated “${name}”` : `Saved “${name}”`)
  }

  const SIZES = [512, 1080, 2048]
  let expSize = SIZES.includes(S0.px) ? S0.px : 1080
  function makePng(px) {
    const lab = st.lab, title = capText(type, st), sub = subline(type, F())
    const pad = Math.round(px * 0.075), qrPx = px - pad * 2
    const capH = lab ? Math.round(px * (sub ? 0.16 : 0.11)) : 0
    const c = document.createElement('canvas')
    c.width = px; c.height = px + capH
    const g = c.getContext('2d')
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height)
    drawCode(g, cur.qr, pad, pad, qrPx, inkOf(st.ink), st.shape, 1)
    if (lab) {
      const fam = '-apple-system, BlinkMacSystemFont, "SF Pro Display", Inter, system-ui, sans-serif'
      g.textAlign = 'center'; g.textBaseline = 'alphabetic'
      let fs = Math.round(px * 0.058)
      g.font = `800 ${fs}px ${fam}`
      while (g.measureText(title).width > px - pad * 2 && fs > 12) { fs -= 2; g.font = `800 ${fs}px ${fam}` }
      g.fillStyle = inkOf(st.ink)
      const y1 = px - pad * 0.35 + fs * 0.62
      g.fillText(title, px / 2, y1)
      if (sub) {
        let fs2 = Math.round(px * 0.034)
        g.font = `600 ${fs2}px ${fam}`
        let s = sub
        while (g.measureText(s).width > px - pad * 2 && s.length > 4) s = s.slice(0, -2) + '…'
        g.fillStyle = '#7a7770'
        g.fillText(s, px / 2, y1 + fs2 * 1.55)
      }
    }
    return c
  }
  function fileName() { return 'qr-' + (suggestName(type, F()).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'code') + '.png' }
  function openExport() {
    if (cur.state !== 'ok') return
    const c = makePng(expSize)
    let url = ''
    try { url = c.toDataURL('image/png') } catch {}
    let canShare = false
    try { canShare = !!(navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], 'x.png', { type: 'image/png' })] })) } catch {}
    const copyLbl = { link: 'Copy link', wifi: 'Copy password', text: 'Copy text', contact: 'Copy contact (vCard)' }[type]
    const canCopy = !(type === 'wifi' && (F().sec === 'nopass' || !F().pass))
    openSheet('export', `${head('Save image')}
<div class="pv"><img alt="QR code image" src="${url}"></div>
<p class="shint">${coarse ? 'Press and hold the image, then choose <b>Save to Photos</b> or <b>Share</b>.' : 'Download the PNG, or right-click the image to copy it.'}</p>
<div class="seg sizes" data-seg="px">${SIZES.map((s) => `<button data-px="${s}" class="${s === expSize ? 'on' : ''}">${s === 512 ? 'Small' : s === 1080 ? 'Medium' : 'Large'}</button>`).join('')}</div>
<div class="spec mono" data-spec>${c.width} × ${c.height} px · PNG · ECC ${st.ecc}</div>
<div class="sact col">${canShare ? `<button class="p" data-s="share">${ic(I.share)}Share image</button>` : ''}${coarse ? '' : `<button class="${canShare ? '' : 'p'}" data-s="download">${ic(I.dl)}Download PNG</button>`}${canCopy ? `<button data-s="copy">${ic(I.copy)}${copyLbl}</button>` : ''}</div>`, { canvas: c })
  }
  function resizeExport(px) {
    if (!sheet || sheet.kind !== 'export') return
    expSize = px
    try { ctx.setState?.({ px }) } catch {}
    const c = makePng(px)
    sheet.canvas = c
    try { sbody.querySelector('.pv img').src = c.toDataURL('image/png') } catch {}
    sbody.querySelectorAll('[data-px]').forEach((b) => b.classList.toggle('on', Number(b.dataset.px) === px))
    sbody.querySelector('[data-spec]').textContent = `${c.width} × ${c.height} px · PNG · ECC ${st.ecc}`
  }
  const toBlob = (c) => new Promise((res, rej) => { try { c.toBlob((b) => (b ? res(b) : rej(new Error('No image'))), 'image/png') } catch (e) { rej(e) } })
  async function shareImage() {
    try {
      const blob = await toBlob(sheet.canvas)
      const file = new File([blob], fileName(), { type: 'image/png' })
      await navigator.share({ files: [file], title: capText(type, st) })
    } catch (e) {
      if (e && e.name === 'AbortError') return
      toast(coarse ? 'Sharing isn’t available — press and hold the image' : 'Sharing isn’t available here')
    }
  }
  async function downloadImage() {
    try {
      const blob = await toBlob(sheet.canvas)
      const url = URL.createObjectURL(blob)
      sheet.url = url
      const a = document.createElement('a')
      a.href = url; a.download = fileName(); a.setAttribute('data-nexow-no-embed', ''); a.style.display = 'none'
      app.appendChild(a); a.click(); a.remove()
      toast('Downloading ' + fileName())
    } catch { toast('Download blocked — right-click the image instead') }
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true } catch {}
    try {
      const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:absolute;left:-9999px;top:0'
      app.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok
    } catch { return false }
  }
  async function copyContent() {
    const f = F()
    const t = type === 'wifi' ? f.pass : type === 'link' ? normUrl(f.url) : type === 'text' ? f.text : cur.pl
    const ok = await copyText(t)
    toast(ok ? { link: 'Link copied', wifi: 'Password copied', text: 'Text copied', contact: 'vCard copied' }[type] : 'Copy isn’t allowed here')
  }

  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !sheet) return
    if (b.dataset.px) { resizeExport(Number(b.dataset.px)); return }
    const s = b.dataset.s
    if (s === 'close') closeSheet()
    else if (s === 'save') doSave(false)
    else if (s === 'save-new') doSave(true)
    else if (s === 'share') shareImage()
    else if (s === 'download') downloadImage()
    else if (s === 'copy') copyContent()
  })
  let scrimDown = false
  const scrim = layer.querySelector('.scrim')
  scrim.addEventListener('pointerdown', () => { scrimDown = true })
  scrim.addEventListener('click', () => { if (!scrimDown) return; scrimDown = false; closeSheet() })
  let drag = null
  function dragStart(e, fromBody) {
    if (fromBody && (sbody.scrollTop > 0 || e.target.closest('input,.seg,button,img'))) return
    drag = { y: e.clientY, dy: 0, t: performance.now(), id: e.pointerId, fromBody, active: !fromBody }
    if (!fromBody) { panel.classList.add('drag'); try { grab.setPointerCapture(e.pointerId) } catch {} }
  }
  function dragMove(e) {
    if (!drag || e.pointerId !== drag.id) return
    drag.dy = Math.max(0, e.clientY - drag.y)
    if (drag.fromBody && !drag.active) {
      if (drag.dy > 12) { drag.active = true; panel.classList.add('drag'); drag.y = e.clientY; drag.dy = 0 } else return
    }
    panel.style.transform = `translateY(${drag.dy}px)`
  }
  function dragEnd() {
    if (!drag) return
    const d = drag; drag = null
    panel.classList.remove('drag')
    if (!d.active) return
    const v = d.dy / Math.max(1, performance.now() - d.t)
    if (d.dy > 110 || (v > 0.6 && d.dy > 30)) closeSheet()
    else panel.style.transform = ''
  }
  grab.addEventListener('pointerdown', (e) => dragStart(e, false))
  sbody.addEventListener('pointerdown', (e) => dragStart(e, true))
  panel.addEventListener('pointermove', dragMove)
  panel.addEventListener('pointerup', dragEnd)
  panel.addEventListener('pointercancel', dragEnd)
  const onKey = (e) => { if (e.key === 'Escape' && layer.classList.contains('show')) closeSheet() }
  document.addEventListener('keydown', onKey)
  cleanups.push(() => document.removeEventListener('keydown', onKey))

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    clearTimeout(toastT)
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.querySelector('button').style.display = undo ? '' : 'none'
    toastEl.classList.add('on')
    toastT = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 4500 : 2400)
  }
  toastEl.querySelector('button').addEventListener('click', () => {
    const f = undoFn; undoFn = null
    clearTimeout(toastT); toastEl.classList.remove('on')
    if (f) f()
  })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── main clicks ─────────────────────────
  app.addEventListener('click', (e) => {
    if (layer.contains(e.target) || toastEl.contains(e.target)) return
    const del = e.target.closest('[data-del]')
    if (del) { e.stopPropagation(); deleteItem(del.dataset.del); return }
    const b = e.target.closest('button'); if (!b) return
    const d = b.dataset
    if (d.tab) return setType(d.tab)
    if (d.lib) return loadItem(d.lib)
    if (d.clear) { fields[type][d.clear] = ''; exOn[type] = false; const inp = formEl.querySelector(`[data-f=${d.clear}]`); if (inp) { inp.value = ''; inp.focus({ preventScroll: true }) } updateHints(); regen(false); saveState(); return }
    if (d.sec) { fields[type].sec = d.sec; exOn[type] = false; renderForm(); regen(false); saveState(); return }
    if (d.ink) { st.ink = d.ink; styEl.querySelectorAll('[data-ink]').forEach((x) => x.classList.toggle('on', x === b)); regen(false); saveState(); return }
    if (d.shape) { st.shape = d.shape; renderStyle(); regen(true); saveState(); return }
    if (d.ecc) { st.ecc = d.ecc; renderStyle(); regen(true); saveState(); return }
    switch (d.act) {
      case 'clear-ex': return clearExample()
      case 'eye': showPass = !showPass; renderForm(); try { formEl.querySelector('#qm-pass')?.focus({ preventScroll: true }) } catch {} return
      case 'hidden': fields[type].hidden = !fields[type].hidden; exOn[type] = false; b.classList.toggle('on', fields[type].hidden); b.setAttribute('aria-checked', fields[type].hidden); regen(false); saveState(); return
      case 'lab': st.lab = !st.lab; renderStyle(); layout(); regen(false); saveState(); return
      case 'clear-label': st.label = ''; renderStyle(); regen(false); saveState(); return
      case 'save': return openSave()
      case 'export': return openExport()
      case 'tolib': return $('[data-libhd]').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
      case 'hide-ex': return setExHidden(true)
      case 'show-ex': return setExHidden(false)
      case 'retry': return loadLib()
    }
  })

  // ───────────────────────── lifecycle ─────────────────────────
  let ro = null
  try {
    let lastW = 0, lastH = 0
    ro = new ResizeObserver(() => {
      const w = root.clientWidth, h = root.clientHeight
      if (Math.abs(w - lastW) < 1 && Math.abs(h - lastH) < 1) return
      lastW = w; lastH = h; layout(); drawLib()
    })
    ro.observe(root)
    cleanups.push(() => ro.disconnect())
  } catch {}
  ctx.onPause?.(() => { flushState(); if (anim) { anim = null; cancelAnimationFrame(raf); raf = 0; drawStage(1) } })
  ctx.onResume?.(() => { drawStage(1) })
  cleanups.push(() => { if (stateT) flushState() })

  renderHead(); renderForm(); renderStyle()
  layout()
  regen(true)
  renderLib()
  loadLib()
}
