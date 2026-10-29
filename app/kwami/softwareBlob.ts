// CPU blob for the Kwami panel when the machine has no WebGL2 context.
//
// `kwami`'s Avatar can only start through three.js WebGLRenderer. Chrome with
// hardware acceleration off no longer grows a software WebGL context (SwiftShader
// is not an automatic fallback), and a WebGPU adapter is not there either — so
// `new Avatar()` throws and the panel used to stop at "the renderer could not
// start". The controls were already live. This draws the same config (skin,
// colors, size, the spikes/depth/flow noise, pose, spin, breathing, shine, glow,
// opacity, wireframe) into a 2D canvas so the preview still moves.
//
// The mesh is a fixed UV sphere displaced by the library's idle formula over a
// cheap trig field instead of simplex noise. It has to stay free of `kwami` and `three`: this
// module is the path that runs precisely because those cannot start.

import type { KwamiBlobConfig } from '~/kwami/blobConfig'

export interface BlobAngles { x: number, y: number, z: number }

const LAT = 26
const LON = 36
const COLS = LON + 1

interface Unit { x: number, y: number, z: number }

const BASE: Unit[] = []
for (let i = 0; i <= LAT; i++) {
  const theta = (i / LAT) * Math.PI
  const y = Math.cos(theta)
  const ring = Math.sin(theta)
  for (let j = 0; j <= LON; j++) {
    const phi = (j / LON) * Math.PI * 2
    BASE.push({ x: ring * Math.cos(phi), y, z: ring * Math.sin(phi) })
  }
}

const QUADS: number[] = []
for (let i = 0; i < LAT; i++) {
  for (let j = 0; j < LON; j++) {
    const a = i * COLS + j
    QUADS.push(a, a + 1, a + COLS, a + 1, a + COLS + 1, a + COLS)
  }
}

interface RGB { r: number, g: number, b: number }

interface Screen {
  x: number
  y: number
  z: number
  r: number
  g: number
  b: number
  a: number
}

let zbuf = new Float32Array(0)

function hex(color: string): RGB {
  const n = Number.parseInt(color.slice(1), 16)
  if (!Number.isFinite(n)) return { r: 255, g: 255, b: 255 }
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

function mix(a: RGB, b: RGB, t: number): RGB {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t
  }
}

/** Skin color from the undisplaced direction, so bands stay glued to the surface. */
function skinColor(skin: string, nx: number, ny: number, nz: number, c: RGB[]): RGB {
  if (skin === 'banded') {
    const band = Math.floor((ny + 1) * 3.5) % 3
    return c[(band + 3) % 3]!
  }
  if (skin === 'striped') {
    const band = Math.floor((nx + 1) * 4) % 3
    return c[(band + 3) % 3]!
  }
  if (skin === 'gradient') {
    const t = (ny + 1) / 2
    return t < 0.5 ? mix(c[0]!, c[1]!, t * 2) : mix(c[1]!, c[2]!, (t - 0.5) * 2)
  }
  if (skin === 'marble') {
    const t = (Math.sin((nx + ny) * 6 + nz * 2) + 1) / 2
    return mix(c[0]!, c[2]!, t * 0.65 + Math.abs(ny) * 0.35)
  }
  if (skin === 'hologram' || skin === 'plasma' || skin === 'iridescent') {
    const t = (Math.sin(nx * 5 + ny * 3 + nz) + 1) / 2
    return mix(c[0]!, mix(c[1]!, c[2]!, t), (ny + 1) / 2)
  }
  const ax = Math.abs(nx)
  const ay = Math.abs(ny)
  const az = Math.abs(nz)
  const s = ax + ay + az || 1
  return {
    r: (c[0]!.r * ax + c[1]!.r * ay + c[2]!.r * az) / s,
    g: (c[0]!.g * ax + c[1]!.g * ay + c[2]!.g * az) / s,
    b: (c[0]!.b * ax + c[1]!.b * ay + c[2]!.b * az) / s
  }
}

/** A smooth signed field standing in for simplex noise: products of warped sines,
 *  whose bumps are about one unit across like the library's `noise3D`. */
function field(x: number, y: number, z: number): number {
  return Math.sin(x * 3 + 1.7 * Math.sin(y * 2.1))
    * Math.cos(y * 3 + 1.3)
    * Math.sin(z * 3 + 0.6 * Math.cos(x * 2.3))
}

/** The library's idle displacement (animateBlobXyz with no audio), term for term:
 *  spikes set the noise frequency, amplitude its depth per axis, time how fast the
 *  sample point drifts through it. Only the noise function is cheaper. */
function displace(p: Unit, config: KwamiBlobConfig, seconds: number): number {
  const { spikes, amplitude, time } = config
  // The library's clock: performance.now() * 3e-5, per axis times the time knob.
  const drift = seconds * 0.03
  const tx = drift * time.x
  const ty = drift * time.y
  const tz = drift * time.z
  const fx = Math.max(0.025, spikes.x)
  const fy = Math.max(0.025, spikes.y)
  const fz = Math.max(0.025, spikes.z)
  const idle = field(p.x * fx * 0.5 + tx, p.y * fy * 0.5 + ty, p.z * fz * 0.5 + tz) * 0.6
    + field(p.x * fx * 0.3 + tx * 0.7, p.y * fy * 0.3 + ty * 0.7, p.z * fz * 0.3 + tz * 0.7) * 0.4
  const depth = Math.abs(p.x) * amplitude.x + Math.abs(p.y) * amplitude.y + Math.abs(p.z) * amplitude.z
  // The library clamps the radius to 0.55–1.45 so a deep setting can't pinch the
  // body into separate pieces.
  return Math.min(1.45, Math.max(0.55, 1 + 0.14 * depth * idle))
}

function rotate(p: Unit, angles: BlobAngles): Unit {
  const cy = Math.cos(angles.y)
  const sy = Math.sin(angles.y)
  const x1 = p.x * cy + p.z * sy
  const z1 = -p.x * sy + p.z * cy
  const cx = Math.cos(angles.x)
  const sx = Math.sin(angles.x)
  const y2 = p.y * cx - z1 * sx
  const z2 = p.y * sx + z1 * cx
  const cz = Math.cos(angles.z)
  const sz = Math.sin(angles.z)
  return { x: x1 * cz - y2 * sz, y: x1 * sz + y2 * cz, z: z2 }
}

function shade(base: RGB, nz: number, config: KwamiBlobConfig): { r: number, g: number, b: number, a: number } {
  // Camera sits on +z, so nz is how squarely the vertex faces the viewer.
  const facing = Math.max(0, nz)
  const lambert = 0.42 + 0.58 * facing
  const spec = Math.pow(facing, 10 + config.shininess * 0.06) * (config.shininess / 420)
  const edge = (1 - facing) * (1 - facing)
  // The skins' rim glow: color * (0.4 + rim * 0.6), scaled by clamp(light / 2.5, 0, 3).
  const glow = Math.min(3, Math.max(0, config.lightIntensity / 2.5)) * (0.4 + edge * 0.6)
  const rim = edge * 0.16 + glow
  return {
    r: Math.min(255, base.r * lambert + 255 * spec + base.r * rim),
    g: Math.min(255, base.g * lambert + 255 * spec + base.g * rim),
    b: Math.min(255, base.b * lambert + 255 * spec + base.b * rim),
    a: Math.round(config.opacity * (0.62 + 0.38 * facing) * 255)
  }
}

function zbuffer(n: number): Float32Array {
  if (zbuf.length !== n) zbuf = new Float32Array(n)
  else zbuf.fill(-1e9)
  return zbuf
}

function put(pixels: Uint8ClampedArray, z: Float32Array, w: number, i: number, depth: number, s: Screen) {
  if (depth <= z[i]!) return
  z[i] = depth
  const o = i * 4
  pixels[o] = s.r
  pixels[o + 1] = s.g
  pixels[o + 2] = s.b
  pixels[o + 3] = s.a
}

function fillTri(pixels: Uint8ClampedArray, z: Float32Array, w: number, h: number, a: Screen, b: Screen, c: Screen) {
  const minX = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)))
  const maxX = Math.min(w - 1, Math.ceil(Math.max(a.x, b.x, c.x)))
  const minY = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)))
  const maxY = Math.min(h - 1, Math.ceil(Math.max(a.y, b.y, c.y)))
  const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)
  if (area > -0.5 && area < 0.5) return
  const inv = 1 / area
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5
      const py = y + 0.5
      const w0 = ((b.x - px) * (c.y - py) - (c.x - px) * (b.y - py)) * inv
      const w1 = ((c.x - px) * (a.y - py) - (a.x - px) * (c.y - py)) * inv
      const w2 = 1 - w0 - w1
      if (w0 < 0 || w1 < 0 || w2 < 0) continue
      const depth = w0 * a.z + w1 * b.z + w2 * c.z
      const i = y * w + x
      if (depth <= z[i]!) continue
      z[i] = depth
      const o = i * 4
      pixels[o] = w0 * a.r + w1 * b.r + w2 * c.r
      pixels[o + 1] = w0 * a.g + w1 * b.g + w2 * c.g
      pixels[o + 2] = w0 * a.b + w1 * b.b + w2 * c.b
      pixels[o + 3] = w0 * a.a + w1 * b.a + w2 * c.a
    }
  }
}

function drawLine(pixels: Uint8ClampedArray, z: Float32Array, w: number, h: number, a: Screen, b: Screen) {
  let x0 = Math.round(a.x)
  let y0 = Math.round(a.y)
  const x1 = Math.round(b.x)
  const y1 = Math.round(b.y)
  const dx = Math.abs(x1 - x0)
  const dy = Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx - dy
  const steps = Math.max(dx, dy, 1)
  for (let n = 0; n <= steps; n++) {
    if (x0 >= 0 && y0 >= 0 && x0 < w && y0 < h) {
      const t = n / steps
      put(pixels, z, w, y0 * w + x0, a.z + (b.z - a.z) * t, {
        x: x0,
        y: y0,
        z: 0,
        r: Math.min(255, a.r + (b.r - a.r) * t + 40),
        g: Math.min(255, a.g + (b.g - a.g) * t + 40),
        b: Math.min(255, a.b + (b.b - a.b) * t + 40),
        a: Math.min(255, a.a + (b.a - a.a) * t)
      })
    }
    if (x0 === x1 && y0 === y1) break
    const e2 = 2 * err
    if (e2 > -dy) { err -= dy; x0 += sx }
    if (e2 < dx) { err += dx; y0 += sy }
  }
}

/**
 * Paint one frame into an RGBA buffer. `angles` is the spin accumulated by the
 * caller (the config stores a speed, not a pose). Transparent outside the blob
 * so the panel background shows through.
 */
export function renderBlobPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  config: KwamiBlobConfig,
  angles: BlobAngles,
  seconds: number
): void {
  if (width <= 0 || height <= 0) return
  pixels.fill(0)
  const z = zbuffer(width * height)
  const colors = [hex(config.colors.x), hex(config.colors.y), hex(config.colors.z)]
  const fit = Math.min(width, height) * 1.15
  const dist = 3.15
  // The library's idle breathing: baseScale * (1 + breathing * 0.15 * sin(perf * 60)).
  const breath = 1 + config.breathing * 0.15 * Math.sin(seconds * 1.8)
  const scale = (config.scale / 3.2) * breath
  const screen: Screen[] = new Array(BASE.length)

  for (let i = 0; i < BASE.length; i++) {
    const dir = BASE[i]!
    const radius = displace(dir, config, seconds) * scale
    const world = rotate(
      { x: dir.x * radius, y: dir.y * radius, z: dir.z * radius },
      angles
    )
    const normal = rotate(dir, angles)
    const s = fit / (dist - world.z)
    const lit = shade(skinColor(config.skin, dir.x, dir.y, dir.z, colors), normal.z, config)
    screen[i] = {
      x: width / 2 + world.x * s,
      y: height / 2 - world.y * s,
      z: world.z,
      r: lit.r,
      g: lit.g,
      b: lit.b,
      a: lit.a
    }
  }

  if (config.wireframe) {
    for (let q = 0; q < QUADS.length; q += 6) {
      const a = screen[QUADS[q]!]!
      const b = screen[QUADS[q + 1]!]!
      const c = screen[QUADS[q + 2]!]!
      const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)
      if (area >= 0) continue
      const d = screen[QUADS[q + 4]!]!
      drawLine(pixels, z, width, height, a, b)
      drawLine(pixels, z, width, height, b, d)
      drawLine(pixels, z, width, height, d, c)
      drawLine(pixels, z, width, height, c, a)
    }
    return
  }

  for (let q = 0; q < QUADS.length; q += 3) {
    fillTri(pixels, z, width, height, screen[QUADS[q]!]!, screen[QUADS[q + 1]!]!, screen[QUADS[q + 2]!]!)
  }
}

/** Drive `renderBlobPixels` from the panel canvas until the returned stop runs. */
export function startSoftwareBlob(
  canvas: HTMLCanvasElement,
  readConfig: () => KwamiBlobConfig
): () => void {
  const ctx = canvas.getContext('2d', { alpha: true })
  if (!ctx) throw new Error('2d context unavailable')

  let stopped = false
  let raf = 0
  let w = 0
  let h = 0
  let buffer: Uint8ClampedArray | null = null
  let image: ImageData | null = null
  const angles = { x: 0, y: 0, z: 0 }
  let pose = ''
  const started = performance.now()

  const frame = () => {
    if (stopped) return
    const config = readConfig()
    // Start from the config's pose, and go back to it whenever the pose itself
    // changes (a preset, the orientation sliders) — the same rule the GL path uses.
    const { x, y, z } = config.orientation
    const key = `${x},${y},${z}`
    if (key !== pose) {
      pose = key
      angles.x = x * Math.PI / 180
      angles.y = y * Math.PI / 180
      angles.z = z * Math.PI / 180
    }
    angles.x += config.rotation.x
    angles.y += config.rotation.y
    angles.z += config.rotation.z
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const nw = Math.floor(canvas.clientWidth * dpr)
    const nh = Math.floor(canvas.clientHeight * dpr)
    if (nw > 0 && nh > 0) {
      if (nw !== w || nh !== h || !buffer || !image) {
        w = nw
        h = nh
        canvas.width = w
        canvas.height = h
        // ImageData wants a Uint8ClampedArray backed by ArrayBuffer. The
        // constructor's return type is ArrayBufferLike, so the cast names the
        // buffer it actually allocated.
        buffer = new Uint8ClampedArray(w * h * 4)
        image = new ImageData(buffer as Uint8ClampedArray<ArrayBuffer>, w, h)
      }
      renderBlobPixels(buffer, w, h, config, angles, (performance.now() - started) / 1000)
      ctx.putImageData(image, 0, 0)
    }
    raf = requestAnimationFrame(frame)
  }

  raf = requestAnimationFrame(frame)
  return () => {
    stopped = true
    cancelAnimationFrame(raf)
  }
}
