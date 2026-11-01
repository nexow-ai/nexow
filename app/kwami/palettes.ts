// Quick color palettes for the Kwami blob's three axis colors — kwami-app's
// useColorPalettes, as plain functions. Each one rolls a fresh harmonious triple
// from color theory (complementary, triadic, …) or a mood (sunset, ocean, …), so
// pressing the same palette twice gives a new variation of it.
//
// Pure and free of `kwami` (see the header of ./blobConfig). `random` is injectable
// so the shapes can be tested deterministically.

export const PALETTE_IDS = [
  'complementary', 'analogous', 'triadic', 'split', 'monochrome', 'warm',
  'cool', 'pastel', 'vibrant', 'sunset', 'ocean', 'forest'
] as const
export type PaletteId = typeof PALETTE_IDS[number]

/** Lucide stand-ins for kwami-app's Phosphor icons (Nexow ships lucide only). */
export const PALETTE_ICONS: Record<PaletteId, string> = {
  complementary: 'i-lucide-contrast',
  analogous: 'i-lucide-blend',
  triadic: 'i-lucide-triangle',
  split: 'i-lucide-split',
  monochrome: 'i-lucide-circle',
  warm: 'i-lucide-sun',
  cool: 'i-lucide-snowflake',
  pastel: 'i-lucide-flower',
  vibrant: 'i-lucide-zap',
  sunset: 'i-lucide-sunset',
  ocean: 'i-lucide-waves',
  forest: 'i-lucide-trees'
}

export interface AxisColors { x: string, y: string, z: string }

/** HSL (h in degrees, any range; s and l in percent) → `#rrggbb`. */
export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360
  const sat = Math.min(100, Math.max(0, s)) / 100
  const lig = Math.min(100, Math.max(0, l)) / 100
  const k = (n: number) => (n + hue / 30) % 12
  const a = sat * Math.min(lig, 1 - lig)
  const f = (n: number) => lig - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  const hex = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0')
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`
}

type Rand = () => number
type Triple = [string, string, string]

const GENERATORS: Record<PaletteId, (r: Rand) => Triple> = {
  complementary: (r) => {
    const h = r() * 360, s = 60 + r() * 30, l = 45 + r() * 20
    return [hslToHex(h, s, l), hslToHex(h + 180, s, l), hslToHex(h + 180, s * 0.7, l + 15)]
  },
  analogous: (r) => {
    const h = r() * 360, s = 55 + r() * 35, l = 45 + r() * 20
    return [hslToHex(h, s, l), hslToHex(h + 30, s, l + 5), hslToHex(h - 30, s, l - 5)]
  },
  triadic: (r) => {
    const h = r() * 360, s = 60 + r() * 30, l = 50 + r() * 15
    return [hslToHex(h, s, l), hslToHex(h + 120, s, l), hslToHex(h + 240, s, l)]
  },
  split: (r) => {
    const h = r() * 360, s = 60 + r() * 30, l = 50 + r() * 15
    return [hslToHex(h, s, l), hslToHex(h + 150, s, l), hslToHex(h + 210, s, l)]
  },
  monochrome: (r) => {
    const h = r() * 360, s = 50 + r() * 40
    return [hslToHex(h, s, 30 + r() * 15), hslToHex(h, s * 0.8, 50 + r() * 10), hslToHex(h, s * 0.6, 70 + r() * 10)]
  },
  warm: (r) => {
    const h = r() * 60, s = 65 + r() * 30, l = 50 + r() * 15
    return [hslToHex(h, s, l), hslToHex(h + 20 + r() * 20, s, l + 5), hslToHex(h - 10 + r() * 10, s * 0.9, l - 5)]
  },
  cool: (r) => {
    const h = 180 + r() * 80, s = 55 + r() * 35, l = 45 + r() * 20
    return [hslToHex(h, s, l), hslToHex(h + 25 + r() * 20, s, l + 5), hslToHex(h - 20 + r() * 15, s * 0.85, l - 5)]
  },
  pastel: (r) => {
    const h1 = r() * 360
    const h2 = (h1 + 60 + r() * 60) % 360
    const h3 = (h2 + 60 + r() * 60) % 360
    return [
      hslToHex(h1, 40 + r() * 20, 80 + r() * 10),
      hslToHex(h2, 35 + r() * 25, 78 + r() * 12),
      hslToHex(h3, 38 + r() * 22, 82 + r() * 8)
    ]
  },
  vibrant: (r) => {
    const h1 = r() * 360
    const h2 = (h1 + 90 + r() * 60) % 360
    const h3 = (h2 + 90 + r() * 60) % 360
    return [
      hslToHex(h1, 85 + r() * 15, 50 + r() * 10),
      hslToHex(h2, 80 + r() * 20, 52 + r() * 10),
      hslToHex(h3, 82 + r() * 18, 48 + r() * 12)
    ]
  },
  sunset: r => [
    hslToHex(15 + r() * 20, 80 + r() * 20, 55 + r() * 15),
    hslToHex(330 + r() * 30, 70 + r() * 25, 60 + r() * 15),
    hslToHex(270 + r() * 40, 50 + r() * 30, 45 + r() * 20)
  ],
  ocean: r => [
    hslToHex(200 + r() * 20, 70 + r() * 25, 45 + r() * 15),
    hslToHex(175 + r() * 25, 60 + r() * 30, 50 + r() * 15),
    hslToHex(210 + r() * 30, 55 + r() * 35, 55 + r() * 20)
  ],
  forest: r => [
    hslToHex(90 + r() * 40, 40 + r() * 35, 35 + r() * 20),
    hslToHex(30 + r() * 20, 35 + r() * 30, 30 + r() * 20),
    hslToHex(70 + r() * 50, 45 + r() * 30, 45 + r() * 20)
  ]
}

/** A fresh roll of one palette, as the blob's X/Y/Z colors. */
export function rollPalette(id: PaletteId, random: Rand = Math.random): AxisColors {
  const [x, y, z] = GENERATORS[id](random)
  return { x, y, z }
}

/** The palette's character for its button: one roll at fixed midpoints, so the
 *  swatch is stable while the button itself rolls something new each press. */
export function paletteSwatch(id: PaletteId): AxisColors {
  return rollPalette(id, () => 0.5)
}
