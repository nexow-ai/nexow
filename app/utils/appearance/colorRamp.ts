// Color ramp helpers for the Appearance settings.
//
// Nuxt UI themes a semantic color (e.g. `primary`) from an 11-stop ramp exposed
// as `--ui-color-primary-50 … -950`. To let a user pick *any* accent we need to
// synthesise that whole ramp from a single hex, and to reuse Tailwind's built-in
// palettes we just point each stop at the corresponding `--color-<name>-<shade>`
// variable. Both paths return the same shape so the apply layer treats them
// uniformly. This module is pure (no DOM) so it stays unit-testable.

export const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const
export type Shade = (typeof SHADES)[number]
export type Ramp = Record<Shade, string>

// OKLCH lightness per stop, tuned to resemble Tailwind's default ramps: very
// light at 50, dropping to a deep 950. Hue is preserved from the source color.
const L_LADDER: Ramp = {
  50: '0.971', 100: '0.936', 200: '0.885', 300: '0.808', 400: '0.704',
  500: '0.637', 600: '0.577', 700: '0.505', 800: '0.444', 900: '0.396', 950: '0.262'
} as unknown as Ramp

// Chroma is eased toward 0 at the extremes so tints/shades don't look neon.
// The mid stops carry the source color's full chroma.
const C_SCALE: Record<Shade, number> = {
  50: 0.28, 100: 0.40, 200: 0.58, 300: 0.78, 400: 0.93, 500: 1, 600: 1,
  700: 0.92, 800: 0.80, 900: 0.70, 950: 0.55
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

// Default accent (green-500) used when an invalid hex would otherwise poison the
// OKLCH math. Matches the custom-accent picker's initial value.
const FALLBACK_HEX = '#22c55e'
const HEX_RE = /^#?(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

/** Whether `v` is a `#rgb` / `#rrggbb` string we can parse. A half-typed value
 *  from the hex field or garbage from an imported theme fails this — callers
 *  reject it before it reaches the ramp math (which would yield `oklch(NaN …)`). */
export function isHex(v: unknown): v is string {
  return typeof v === 'string' && HEX_RE.test(v.trim())
}

/** Convert a `#rrggbb` (or `#rgb`) hex to OKLCH chroma + hue (degrees). */
export function hexToChromaHue(hex: string): { c: number; h: number } {
  let s = hex.trim().replace(/^#/, '')
  if (s.length === 3) s = s.split('').map(ch => ch + ch).join('')
  const r = srgbToLinear(parseInt(s.slice(0, 2), 16) / 255)
  const g = srgbToLinear(parseInt(s.slice(2, 4), 16) / 255)
  const b = srgbToLinear(parseInt(s.slice(4, 6), 16) / 255)

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const k = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)

  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * k
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * k

  const c = Math.sqrt(a * a + bb * bb)
  let h = (Math.atan2(bb, a) * 180) / Math.PI
  if (h < 0) h += 360
  return { c, h }
}

/** Synthesise a full 11-stop ramp of `oklch(...)` strings from a single hex.
 *  A non-hex input falls back to the default accent so the ramp is never NaN. */
export function rampFromHex(hex: string): Ramp {
  const { c, h } = hexToChromaHue(isHex(hex) ? hex : FALLBACK_HEX)
  const out = {} as Ramp
  for (const shade of SHADES) {
    const chroma = +(c * C_SCALE[shade]).toFixed(4)
    out[shade] = `oklch(${L_LADDER[shade]} ${chroma} ${h.toFixed(2)})`
  }
  return out
}

// Custom neutrals keep the hue of the picked color but clamp chroma low, so the
// result reads as a tinted gray (cool/warm) rather than a saturated color —
// matching how Tailwind's slate/zinc/stone families carry only a faint tint.
const NEUTRAL_MAX_CHROMA = 0.035

/** Synthesise a desaturated (near-gray) 11-stop ramp from a single hex. */
export function neutralRampFromHex(hex: string): Ramp {
  const { c, h } = hexToChromaHue(isHex(hex) ? hex : FALLBACK_HEX)
  const base = Math.min(c, NEUTRAL_MAX_CHROMA)
  const out = {} as Ramp
  for (const shade of SHADES) {
    const chroma = +(base * C_SCALE[shade]).toFixed(4)
    out[shade] = `oklch(${L_LADDER[shade]} ${chroma} ${h.toFixed(2)})`
  }
  return out
}

/** Map each stop to Tailwind's own `--color-<name>-<shade>` variable. */
export function paletteRamp(name: string): Ramp {
  const out = {} as Ramp
  for (const shade of SHADES) out[shade] = `var(--color-${name}-${shade})`
  return out
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** Shortest-path hue blend on the 0–360° circle. */
function lerpHue(from: number, to: number, t: number): number {
  const delta = ((to - from + 540) % 360) - 180
  return (from + delta * t + 360) % 360
}

/** Bias interpolation toward endpoints so the ramp keeps each hue longer. */
function contrastEase(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)
}

/** Vivid mid-ramp chroma for the RGB LED sweep — close to Tailwind's primaries. */
export const RGB_CHROMA = 0.214

/** An 11-stop primary ramp whose hue is a CSS expression (the animated
 *  `--nexow-rgb-hue`). Lightness and chroma stay fixed so only the colour
 *  travels — the same motion as a real LED strip. */
export function rgbHueRamp(hueExpr = 'var(--nexow-rgb-hue)'): Ramp {
  const out = {} as Ramp
  for (const shade of SHADES) {
    const chroma = +(RGB_CHROMA * C_SCALE[shade]).toFixed(4)
    out[shade] = `oklch(${L_LADDER[shade]} ${chroma} ${hueExpr})`
  }
  return out
}

/** Synthesise an 11-stop ramp that shifts hue/chroma from `from` → `to` across
 *  the lightness ladder — used for gradient accent presets in Appearance. */
export function rampFromGradient(from: string, to: string): Ramp {
  const a = hexToChromaHue(isHex(from) ? from : FALLBACK_HEX)
  const b = hexToChromaHue(isHex(to) ? to : FALLBACK_HEX)
  const out = {} as Ramp
  const shades = SHADES as readonly Shade[]
  for (let i = 0; i < shades.length; i++) {
    const shade = shades[i]!
    const t = contrastEase(i / (shades.length - 1))
    const chromaBoost = 1 + 0.18 * Math.sin(t * Math.PI)
    const chroma = +(lerp(a.c, b.c, t) * C_SCALE[shade] * chromaBoost).toFixed(4)
    const hue = lerpHue(a.h, b.h, t)
    out[shade] = `oklch(${L_LADDER[shade]} ${chroma} ${hue.toFixed(2)})`
  }
  return out
}
