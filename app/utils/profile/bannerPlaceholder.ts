// Deterministic banner fill for profiles that never uploaded an image.
//
// Same seed → same gradient for every viewer, every session, with nothing stored.
// Built from two soft blobs over a linear wash so a blank banner still reads as
// a designed surface rather than a flat `bg-elevated` slab.

function hashSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function oklch(l: number, c: number, h: number): string {
  return `oklch(${l} ${c} ${h})`
}

/** CSS background style for a profile banner placeholder, seeded by profile id. */
export function profileBannerPlaceholderStyle(seed: string | null | undefined): { backgroundImage: string } {
  const h = hashSeed(seed?.trim() || 'nexow')
  const hueA = h % 360
  const hueB = (hueA + 48 + ((h >>> 8) % 72)) % 360
  const hueC = (hueA + 160 + ((h >>> 16) % 80)) % 360
  const angle = (h >>> 4) % 360
  const x1 = 18 + (h % 36)
  const y1 = 22 + ((h >>> 8) % 36)
  const x2 = 58 + ((h >>> 16) % 30)
  const y2 = 48 + ((h >>> 20) % 34)

  const a = oklch(0.58, 0.17, hueA)
  const b = oklch(0.44, 0.15, hueB)
  const c = oklch(0.32, 0.11, hueC)

  return {
    backgroundImage: [
      `radial-gradient(ellipse 85% 70% at ${x1}% ${y1}%, ${a}, transparent 68%)`,
      `radial-gradient(ellipse 75% 60% at ${x2}% ${y2}%, ${b}, transparent 65%)`,
      `linear-gradient(${angle}deg, ${c}, ${b} 55%, ${a})`
    ].join(', ')
  }
}
