// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import { addUsageEvent, clearUsageEvents, getUsageEvents, type UsageEvent } from '~/account/usageDb'
import { zeroUsage } from '~/ai-codegen/usage'

const base = (over: Partial<Omit<UsageEvent, 'id' | 'time'>> = {}): Omit<UsageEvent, 'id' | 'time'> => ({
  kind: 'widget',
  mode: 'private',
  model: 'claude-opus-4-8',
  label: 'a btc chart',
  usage: { ...zeroUsage(), inputTokens: 100, outputTokens: 50 },
  ...over
})

afterEach(async () => {
  vi.restoreAllMocks()
  await clearUsageEvents()
})

describe('usageDb', () => {
  it('persists an event with a generated id + timestamp and reads it back', async () => {
    const event = await addUsageEvent(base({ widgetId: 'w-1', versionId: 'v-1' }))
    expect(event.id).toBeTruthy()
    expect(event.time).toBeGreaterThan(0)

    const events = await getUsageEvents()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      kind: 'widget',
      widgetId: 'w-1',
      versionId: 'v-1',
      usage: { inputTokens: 100, outputTokens: 50 }
    })
  })

  it('returns events newest first and honors the limit', async () => {
    // Pin Date.now (NOT fake timers — those freeze fake-indexeddb's event loop)
    // so the ordering is deterministic even within one millisecond.
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1_700_000_000_000)
    await addUsageEvent(base({ label: 'oldest' }))
    now.mockReturnValue(1_700_000_001_000)
    await addUsageEvent(base({ label: 'middle' }))
    now.mockReturnValue(1_700_000_002_000)
    await addUsageEvent(base({ label: 'newest' }))

    const all = await getUsageEvents()
    expect(all.map((e) => e.label)).toEqual(['newest', 'middle', 'oldest'])

    const limited = await getUsageEvents(2)
    expect(limited.map((e) => e.label)).toEqual(['newest', 'middle'])
  })

  it('caps stored labels to a display snippet', async () => {
    const event = await addUsageEvent(base({ label: 'x'.repeat(500) }))
    expect(event.label.length).toBeLessThanOrEqual(201) // 200 + ellipsis
    expect(event.label.endsWith('…')).toBe(true)
  })

  it('clearUsageEvents forgets the whole history', async () => {
    await addUsageEvent(base())
    await clearUsageEvents()
    expect(await getUsageEvents()).toEqual([])
  })
})
