// Client-side "would this bot fire?" preview. Runs the SAME pure processor code
// the server executes (app/bots/contract.ts is isomorphic) over freshly-fetched
// candles, and reads the processor's own state to report whether the condition is
// CURRENTLY met plus the observed metrics. This exists because a server dry-run
// starts from empty state, and every condition processor deliberately seeds
// without firing on its first run — so "dry-run emitted nothing" says nothing.
// DOM-free and unit-tested; the fetch lives in BotSpecPreview.vue.

import { runProcessor, type BotSpec } from '~/bots/contract'
import type { Candle } from '~/connections/contract'

export interface PreviewMetric {
  /** i18n leaf under bots.preview.metric.* */
  key: string
  value: string
}

export interface SpecPreview {
  status: 'ok' | 'error'
  /** Human-readable problem (insufficient candles, no volume data…). */
  error?: string
  /** Whether the condition is met on the latest candle — null for processors
   *  without a standing condition (digest) or edge-only ones (crossover). */
  matched: boolean | null
  metrics: PreviewMetric[]
  lastClose: number | null
  candleCount: number
}

const fmt = (v: unknown, digits = 2): string => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—'
  // Prices keep their natural precision; tiny values keep more digits.
  const abs = Math.abs(v)
  const d = abs >= 1000 ? 0 : abs >= 1 ? digits : 4
  return v.toLocaleString('en-US', { maximumFractionDigits: d })
}

/** How many candles a spec needs for a meaningful preview (bounded like the
 *  runtime: the venue caps the request anyway). */
export function previewLimit(spec: BotSpec): number {
  const p = spec.params
  const need = Math.max(
    Number(p.lookback ?? 0) + 2,
    Number(p.slow ?? 0) + 1,
    Number(p.period ?? 0) + 2,
    60
  )
  return Math.min(Math.max(spec.source.limit ?? 0, need), 300)
}

/** Evaluate a candle-fed spec against live candles. Never throws. */
export function previewSpec(spec: BotSpec, candles: Candle[], now: number): SpecPreview {
  const last = candles[candles.length - 1]
  const base = { lastClose: last?.close ?? null, candleCount: candles.length }
  let out: ReturnType<typeof runProcessor>
  try {
    out = runProcessor(spec, candles, {}, now)
  } catch (e) {
    return { status: 'error', error: e instanceof Error ? e.message : 'preview failed', matched: null, metrics: [], ...base }
  }

  // A processor that couldn't evaluate says so in its logs and leaves state alone.
  const blocked = out.logs.find((l) => l.startsWith('need ') || l === 'no candles' || l.includes('no volume'))
  if (blocked) return { status: 'error', error: blocked, matched: null, metrics: [], ...base }

  const s = out.state
  switch (spec.processor) {
    case 'threshold':
      return { status: 'ok', matched: s.matched === true, metrics: [{ key: 'observed', value: fmt(s.lastValue) }], ...base }
    case 'change':
      return { status: 'ok', matched: s.matched === true, metrics: [{ key: 'changePct', value: `${fmt(s.changePct)}%` }], ...base }
    case 'rsi':
      return { status: 'ok', matched: s.matched === true, metrics: [{ key: 'rsi', value: fmt(s.rsi) }], ...base }
    case 'volume-spike':
      return { status: 'ok', matched: s.matched === true, metrics: [{ key: 'ratio', value: `${fmt(s.ratio)}×` }], ...base }
    case 'crossover':
      return {
        status: 'ok',
        // A crossover fires on the flip, not on a standing state — report the
        // current relation instead of pretending there's a live condition.
        matched: null,
        metrics: [
          { key: 'fastMa', value: fmt(s.fastMa) },
          { key: 'slowMa', value: fmt(s.slowMa) },
          { key: 'trend', value: typeof s.sign === 'number' && s.sign !== 0 ? (s.sign > 0 ? 'bullish' : 'bearish') : '—' }
        ],
        ...base
      }
    case 'digest': {
      const payload = out.signals[0]?.payload ?? {}
      return {
        status: 'ok',
        matched: null,
        metrics: [
          { key: 'high', value: fmt(payload.high) },
          { key: 'low', value: fmt(payload.low) },
          { key: 'changePct', value: `${fmt(payload.changePct)}%` }
        ],
        ...base
      }
    }
    default:
      return { status: 'error', error: 'preview not supported for this processor', matched: null, metrics: [], ...base }
  }
}
