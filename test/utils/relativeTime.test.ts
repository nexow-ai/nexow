// @vitest-environment node
// One formatter now backs nine surfaces that each used to carry their own copy,
// so the rungs of the ladder and the two options that were genuinely different
// between those copies (localised fallback date, and whether days are shown at
// all) are pinned here.

import { describe, it, expect } from 'vitest'
import { formatRelativeTime } from '~/utils/relativeTime'

const NOW = Date.UTC(2026, 6, 29, 12, 0, 0)
const ago = (ms: number) => new Date(NOW - ms).toISOString()

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR

describe('formatRelativeTime', () => {
  it('walks the ladder', () => {
    expect(formatRelativeTime(ago(5 * SEC), NOW, { now: 'now' })).toBe('now')
    expect(formatRelativeTime(ago(59 * SEC), NOW, { now: 'now' })).toBe('now')
    expect(formatRelativeTime(ago(3 * MIN), NOW, { now: 'now' })).toBe('3m')
    expect(formatRelativeTime(ago(5 * HOUR), NOW, { now: 'now' })).toBe('5h')
    expect(formatRelativeTime(ago(3 * DAY), NOW, { now: 'now' })).toBe('3d')
  })

  it('falls back to a date past a week', () => {
    const out = formatRelativeTime(ago(9 * DAY), NOW, { now: 'now', locale: 'en-US' })
    expect(out).toBe('Jul 20')
  })

  it('adds the year to a date from another year', () => {
    expect(formatRelativeTime(ago(400 * DAY), NOW, { now: 'now', locale: 'en-US' })).toBe('Jun 24, 2025')
  })

  it('speaks the locale\'s units', () => {
    expect(formatRelativeTime(ago(3 * DAY), NOW, { now: 'now', locale: 'fr' })).toBe('3j')
    expect(formatRelativeTime(ago(3 * MIN), NOW, { now: 'now', locale: 'fr-CH' })).toBe('3min')
    expect(formatRelativeTime(ago(5 * HOUR), NOW, { now: 'now', locale: 'xx' })).toBe('5h')
  })

  it("coarsest: 'hour' skips the days rung entirely", () => {
    const out = formatRelativeTime(ago(3 * DAY), NOW, { now: 'now', locale: 'en-US', coarsest: 'hour' })
    expect(out).toBe('Jul 26')
  })

  it('accepts epoch millis as well as ISO strings', () => {
    expect(formatRelativeTime(NOW - 3 * MIN, NOW, { now: 'now' })).toBe('3m')
  })

  it('never renders a negative age for a clock-skewed future timestamp', () => {
    expect(formatRelativeTime(ago(-5 * MIN), NOW, { now: 'now' })).toBe('now')
  })

  it('returns an empty string for missing or unparseable input', () => {
    expect(formatRelativeTime(null, NOW, { now: 'now' })).toBe('')
    expect(formatRelativeTime(undefined, NOW, { now: 'now' })).toBe('')
    expect(formatRelativeTime('', NOW, { now: 'now' })).toBe('')
    expect(formatRelativeTime('not a date', NOW, { now: 'now' })).toBe('')
  })
})
