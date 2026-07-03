import { describe, it, expect, beforeEach } from 'vitest'
import { recordUsage, useUsage } from '~/composables/account/useUsage'
import { zeroUsage } from '~/ai-codegen/usage'

// The composable's refs are module-level singletons (shared with the Account
// panel), so reset through the public API between cases.
beforeEach(async () => {
  const { clear, load } = useUsage()
  await load()
  await clear()
})

const input = (label: string, tokens = 100) => ({
  kind: 'widget' as const,
  mode: 'private' as const,
  model: 'claude-opus-4-8',
  label,
  usage: { ...zeroUsage(), inputTokens: tokens, outputTokens: 10 }
})

describe('useUsage', () => {
  it('recordUsage persists and prepends to the loaded reactive list', async () => {
    const { events } = useUsage()
    await recordUsage(input('first'))
    await recordUsage(input('second'))
    expect(events.value.map((e) => e.label)).toEqual(['second', 'first'])

    // A fresh load() reads the same events back from IndexedDB.
    const { load } = useUsage()
    await load()
    expect(events.value).toHaveLength(2)
  })

  it('totals accumulate every event, and clear() empties both store and list', async () => {
    const { events, totals, clear } = useUsage()
    await recordUsage(input('a', 100))
    await recordUsage(input('b', 250))
    expect(totals.value.inputTokens).toBe(350)
    expect(totals.value.outputTokens).toBe(20)

    await clear()
    expect(events.value).toEqual([])
    expect(totals.value).toEqual(zeroUsage())
  })
})
