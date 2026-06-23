import { describe, it, expect, beforeEach } from 'vitest'
import { useGroupPick } from '~/composables/useGroupPick'

describe('useGroupPick', () => {
  beforeEach(() => useGroupPick().reset())

  it('arms a source on start and clears it on reset', () => {
    const g = useGroupPick()
    expect(g.sourceId.value).toBeNull()
    g.start('w1')
    expect(g.sourceId.value).toBe('w1')
    g.reset()
    expect(g.sourceId.value).toBeNull()
  })

  it('shares state across instances', () => {
    const a = useGroupPick()
    const b = useGroupPick()
    a.start('x')
    expect(b.sourceId.value).toBe('x')
  })
})
