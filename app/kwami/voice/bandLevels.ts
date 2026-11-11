// Analyser bins → bass / mid / high levels (0..1). Pure.
//
// The black-hole renderer never reads the audio itself (kwami ≤2.3: Avatar doesn't hand
// it KwamiAudio and its updateAudio() is empty) — the host has to push
// `setAudioLevels(bass, mid, high)` every frame. Bands follow the blob's own split
// (animation.ts): low < 10 % of the bins, mid < 40 %, high < 70 %; the top is ignored.

export interface BandLevels {
  bass: number
  mid: number
  high: number
}

const SILENT: BandLevels = Object.freeze({ bass: 0, mid: 0, high: 0 })

function avg(bins: ArrayLike<number>, from: number, to: number): number {
  if (to <= from) return 0
  let sum = 0
  for (let i = from; i < to; i++) sum += bins[i]!
  return sum / (to - from) / 255
}

export function bandLevels(bins: ArrayLike<number> | null | undefined): BandLevels {
  const n = bins?.length ?? 0
  if (!bins || n < 4) return SILENT
  const b1 = Math.max(1, Math.floor(n * 0.1))
  const b2 = Math.max(b1 + 1, Math.floor(n * 0.4))
  const b3 = Math.max(b2 + 1, Math.floor(n * 0.7))
  return { bass: avg(bins, 0, b1), mid: avg(bins, b1, b2), high: avg(bins, b2, Math.min(n, b3)) }
}

/** RMS-ish 0..1 loudness of the same bins — the voice bar's orb and meters. */
export function overallLevel(bins: ArrayLike<number> | null | undefined): number {
  const n = bins?.length ?? 0
  if (!bins || !n) return 0
  return avg(bins, 0, Math.floor(n * 0.7) || n)
}
