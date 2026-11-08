// The glance is what a native home screen widget draws, read from a phone's lock
// screen. These pin the promises the Swift and Kotlin readers rely on: every
// stored glance has a known template and what that template needs, nothing is
// longer than its slot, the server clock stamps it, and it never exceeds 4 KB.
import { describe, expect, it } from 'vitest'
import {
  GLANCE_LIMITS,
  GLANCE_MAX_BYTES,
  GLANCE_TEMPLATES,
  GLANCE_VERSION,
  clampGlanceText,
  glanceBytes,
  normalizeGlance,
  sameGlance
} from '~/native/glanceContract'

const NOW = 1_800_000_000_000

function ok(input: unknown) {
  const result = normalizeGlance(input, NOW)
  if (!result.ok) throw new Error(result.error)
  return result.glance as unknown as Record<string, unknown>
}

function refused(input: unknown): string {
  const result = normalizeGlance(input, NOW)
  if (result.ok) throw new Error('expected a refusal')
  return result.error
}

describe('normalizeGlance', () => {
  it('stamps the version and the server clock, never the widget one', () => {
    const g = ok({ template: 'metric', value: 7, updatedAt: 1, v: 99 })
    expect(g.v).toBe(GLANCE_VERSION)
    expect(g.updatedAt).toBe(NOW)
  })

  it('refuses what no native template can draw', () => {
    expect(refused(null)).toMatch(/object/)
    expect(refused([1, 2])).toMatch(/object/)
    expect(refused({ template: 'html', value: 1 })).toMatch(/template must be one of/)
    expect(refused({ template: 'metric' })).toMatch(/value/)
    expect(refused({ template: 'progress', value: 3, goal: 0 })).toMatch(/goal/)
    expect(refused({ template: 'list', items: [] })).toMatch(/at least one item/)
    expect(refused({ template: 'sparkline', points: [1] })).toMatch(/2 numeric points/)
    expect(refused({ template: 'countdown', target: 'soon' })).toMatch(/target/)
    expect(refused({ template: 'quote', text: '  ' })).toMatch(/text/)
  })

  it('draws a metric, with a delta read from text', () => {
    const g = ok({ template: 'metric', title: 'BTC', value: 64250.5, unit: 'USD', delta: '+2.4%' })
    expect(g).toMatchObject({ template: 'metric', title: 'BTC', value: '64250.5', unit: 'USD' })
    expect(g.delta).toEqual({ text: '+2.4%', trend: 'up' })
    expect(ok({ template: 'metric', value: 1, delta: '−3' }).delta).toEqual({ text: '−3', trend: 'down' })
    expect(ok({ template: 'metric', value: 1, delta: { text: '-1', trend: 'down', good: true } }).delta).toEqual({
      text: '-1',
      trend: 'down',
      good: true
    })
  })

  it('keeps a list to five labelled rows', () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ label: `Bet ${i}`, value: `${50 + i}%`, state: 'good' }))
    const g = ok({ template: 'list', title: 'Top Polymarket', items: [{ value: 'no label' }, ...items] })
    const list = g.items as { label: string }[]
    expect(list).toHaveLength(GLANCE_LIMITS.listItems)
    expect(list[0]).toEqual({ label: 'Bet 0', value: '50%', state: 'good' })
    expect(ok({ template: 'list', items: ['plain', 3] }).items).toEqual([{ label: 'plain' }, { label: '3' }])
  })

  it('accepts a progress, a countdown in seconds or ISO, a quote and a sparkline', () => {
    expect(ok({ template: 'progress', value: '5', goal: 8, label: 'Glasses', style: 'ring' })).toMatchObject({
      value: 5,
      goal: 8,
      style: 'ring'
    })
    expect(ok({ template: 'countdown', target: 1_900_000_000 }).target).toBe(1_900_000_000_000)
    expect(ok({ template: 'countdown', target: '2030-01-01T00:00:00Z' }).target).toBe(Date.parse('2030-01-01T00:00:00Z'))
    expect(ok({ template: 'quote', text: 'Ship it.', author: 'Someone' })).toMatchObject({ text: 'Ship it.' })
    const points = Array.from({ length: 60 }, (_, i) => i + 0.123456)
    const spark = ok({ template: 'sparkline', points: [...points, 'x'] }).points as number[]
    expect(spark).toHaveLength(GLANCE_LIMITS.sparkPoints)
    expect(spark.at(-1)).toBe(59.1235)
  })

  it('clamps text instead of refusing it, and flattens control characters', () => {
    const g = ok({ template: 'metric', value: '1', title: `Line\nbreak ${'x'.repeat(80)}` })
    const title = g.title as string
    expect(title.startsWith('Line break')).toBe(true)
    expect([...title]).toHaveLength(GLANCE_LIMITS.title)
    expect(title.endsWith('…')).toBe(true)
    expect(clampGlanceText('🔥'.repeat(5), 3)).toBe('🔥🔥…')
  })

  it('keeps only known accents and hex colors, and bounds staleAfter', () => {
    expect(ok({ template: 'metric', value: 1, accent: 'green' }).accent).toBe('green')
    expect(ok({ template: 'metric', value: 1, accent: '#FF8800' }).accent).toBe('#ff8800')
    expect(ok({ template: 'metric', value: 1, accent: 'url(javascript:1)' }).accent).toBeUndefined()
    expect(ok({ template: 'metric', value: 1, staleAfter: 1e9 }).staleAfter).toBe(GLANCE_LIMITS.staleAfterMax)
    expect(ok({ template: 'metric', value: 1, staleAfter: -5 }).staleAfter).toBeUndefined()
  })

  it('stores only the fields of its template', () => {
    const g = ok({ template: 'quote', text: 'Hi', token: 'secret', deepLink: 'https://evil.example' })
    expect(Object.keys(g).sort()).toEqual(['template', 'text', 'updatedAt', 'v'])
  })

  it('never stores more than 4 KB', () => {
    for (const template of GLANCE_TEMPLATES) {
      const big = {
        template,
        title: 'x'.repeat(500),
        value: template === 'progress' ? 1e300 : 'y'.repeat(500),
        goal: 10,
        unit: 'z'.repeat(50),
        subtitle: 's'.repeat(500),
        items: Array.from({ length: 50 }, () => ({ label: 'l'.repeat(500), value: 'v'.repeat(500) })),
        points: Array.from({ length: 500 }, () => 123456.789012),
        target: NOW,
        text: 'q'.repeat(5000),
        author: 'a'.repeat(500)
      }
      const result = normalizeGlance(big, NOW)
      expect(result.ok).toBe(true)
      if (result.ok) expect(glanceBytes(result.glance)).toBeLessThanOrEqual(GLANCE_MAX_BYTES)
    }
  })
})

describe('sameGlance', () => {
  it('ignores the stamp, not the content', () => {
    const a = ok({ template: 'metric', value: 1 })
    expect(sameGlance(a, { ...a, updatedAt: NOW + 5000 })).toBe(true)
    expect(sameGlance(a, { ...a, value: '2' })).toBe(false)
    expect(sameGlance(a, null)).toBe(false)
  })
})
