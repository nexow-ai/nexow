// Latency of a spoken turn, stage by stage — pure. Device-local (never synced).
//
// A spoken turn is a relay: you stop talking → the words come back from speech-to-text
// → the Copilot's first words arrive → the first chunk is synthesised and starts playing.
// The total (you stop → you hear Kwami) is what people feel; the stages say which leg
// to blame. kwami.io shows the same breakdown in its Metrics panel.

export interface VoiceTurnMarks {
  /** You stopped talking (end of the utterance). */
  speechEnd?: number
  /** The transcript came back. */
  transcript?: number
  /** The first answer text arrived. */
  firstText?: number
  /** The first chunk was handed to text-to-speech. */
  firstChunk?: number
  /** The first audio sample started playing. */
  firstAudio?: number
}

export interface VoiceTurnTiming {
  id: string
  /** Epoch ms the turn started (for the list). */
  at: number
  sttMs: number | null
  llmMs: number | null
  ttsMs: number | null
  totalMs: number | null
  /** Seconds of Kwami's voice this turn. */
  spokenSec: number
}

export const METRICS_RING = 20

const span = (a?: number, b?: number): number | null =>
  typeof a === 'number' && typeof b === 'number' && b >= a ? Math.round(b - a) : null

export function turnTiming(id: string, at: number, m: VoiceTurnMarks, spokenSec = 0): VoiceTurnTiming {
  return {
    id,
    at,
    sttMs: span(m.speechEnd, m.transcript),
    llmMs: span(m.transcript, m.firstText),
    ttsMs: span(m.firstChunk, m.firstAudio),
    totalMs: span(m.speechEnd, m.firstAudio),
    spokenSec: Math.max(0, Math.round(spokenSec * 10) / 10)
  }
}

/** Newest first, capped. */
export function pushTiming(list: readonly VoiceTurnTiming[], t: VoiceTurnTiming, max = METRICS_RING): VoiceTurnTiming[] {
  return [t, ...list.filter((x) => x.id !== t.id)].slice(0, max)
}

/** Nearest-rank percentile of the finite values (null when there are none). */
export function percentile(values: readonly (number | null)[], p: number): number | null {
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return null
  const rank = Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1))
  return v[rank]!
}

export interface StageStats {
  median: number | null
  p90: number | null
}

export interface VoiceMetricsSummary {
  turns: number
  stt: StageStats
  llm: StageStats
  tts: StageStats
  total: StageStats
  spokenSec: number
}

export function summarizeTimings(list: readonly VoiceTurnTiming[]): VoiceMetricsSummary {
  const stats = (pick: (t: VoiceTurnTiming) => number | null): StageStats => {
    const v = list.map(pick)
    return { median: percentile(v, 50), p90: percentile(v, 90) }
  }
  return {
    turns: list.length,
    stt: stats((t) => t.sttMs),
    llm: stats((t) => t.llmMs),
    tts: stats((t) => t.ttsMs),
    total: stats((t) => t.totalMs),
    spokenSec: Math.round(list.reduce((n, t) => n + t.spokenSec, 0) * 10) / 10
  }
}
