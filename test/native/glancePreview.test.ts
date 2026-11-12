// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  countdownText, glanceAccent, isGlanceStale, listRows, progressFraction, progressText, sparkPath, updatedLine
} from '~/native/glancePreview'
import type { Glance } from '~/native/glanceContract'

const now = Date.UTC(2026, 10, 12, 9)

describe('home widget preview rules', () => {
  it('maps accents as the extension does', () => {
    expect(glanceAccent('blue', false)).toBe('#0A84FF')
    expect(glanceAccent('#123abc', true)).toBe('#123abc')
    expect(glanceAccent(undefined, true)).toBe('#2DD4BF')
    expect(glanceAccent('nope', false)).toBe('#0D9488')
  })

  it('says how old the data is, and when it is stale', () => {
    expect(updatedLine(now - 20_000, now)).toBe('Updated just now')
    expect(updatedLine(now - 3 * 60_000, now)).toBe('Updated 3 min ago')
    expect(updatedLine(now - 5 * 3_600_000, now)).toBe('Updated 5 h ago')
    const g = { v: 1, template: 'metric', value: '1', updatedAt: now - 120_000, staleAfter: 60 } as Glance
    expect(isGlanceStale(g, now)).toBe(true)
    expect(isGlanceStale({ ...g, staleAfter: 600 } as Glance, now)).toBe(false)
  })

  it('formats progress and countdowns', () => {
    expect(progressText(6, 8)).toBe('6/8')
    expect(progressText(2.5, 10)).toBe('2.5/10')
    expect(progressFraction(12, 8)).toBe(1)
    expect(progressFraction(1, 0)).toBe(0)
    expect(countdownText(now + 25 * 86_400_000, now)).toBe('25 d')
    expect(countdownText(now + 192 * 60_000, now)).toBe('3 h 12 min')
    expect(countdownText(now - 1, now)).toBe('Now!')
  })

  it('draws a sparkline top to bottom and keeps the rows that fit', () => {
    expect(sparkPath([1, 3], 10, 10)).toBe('M0.0,10.0 L10.0,0.0')
    expect(sparkPath([1], 10, 10)).toBe('')
    expect(listRows('small')).toBe(4)
    expect(listRows('large')).toBe(5)
  })
})
