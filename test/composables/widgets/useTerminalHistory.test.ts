import { beforeEach, describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { useTerminalHistory } from '~/composables/widgets/useTerminalHistory'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'

const KEY = 'nexow-widget-terminal-history'

/**
 * The ring is backed by useState, which is shared for the whole file — clearing
 * storage and the bind guards is not enough, the value itself has to be reset or
 * every case after the first inherits the previous one's history. (`cursor` and
 * `stash` are plain refs, so they are already fresh per call.)
 */
function freshHistory() {
  __resetPersistedStateBindingsForTests()
  localStorage.clear()
  const h = useTerminalHistory()
  h.items.value = []
  return h
}

describe('useTerminalHistory', () => {
  beforeEach(() => {
    freshHistory()
  })

  it('records commands in order', () => {
    const h = freshHistory()
    h.push('a')
    h.push('b')
    expect(h.items.value).toEqual(['a', 'b'])
  })

  it('trims whitespace and ignores empty input', () => {
    const h = freshHistory()
    h.push('  a  ')
    h.push('   ')
    expect(h.items.value).toEqual(['a'])
  })

  it('collapses consecutive duplicates', () => {
    const h = freshHistory()
    h.push('ctx.state')
    h.push('ctx.state')
    h.push('other')
    h.push('ctx.state')
    expect(h.items.value).toEqual(['ctx.state', 'other', 'ctx.state'])
  })

  it('caps the ring at 50 entries, keeping the newest', () => {
    const h = freshHistory()
    for (let i = 0; i < 60; i++) h.push(`c${i}`)
    expect(h.items.value).toHaveLength(50)
    expect(h.items.value[0]).toBe('c10')
    expect(h.items.value.at(-1)).toBe('c59')
  })

  it('truncates an over-long command', () => {
    const h = freshHistory()
    h.push('x'.repeat(900))
    expect(h.items.value[0]).toHaveLength(500)
  })

  it('persists by replacing the array, not mutating it', async () => {
    // usePersistedJsonState's watch is shallow, so an in-place push would never
    // reach storage. Assert through localStorage, which is the thing that breaks.
    const h = freshHistory()
    h.push('ctx.state')
    await nextTick()
    expect(JSON.parse(localStorage.getItem(KEY) ?? '[]')).toEqual(['ctx.state'])
  })

  it('walks back through history with prev', () => {
    const h = freshHistory()
    h.push('one')
    h.push('two')
    expect(h.prev('')).toBe('two')
    expect(h.prev('')).toBe('one')
    // Nothing older.
    expect(h.prev('')).toBeNull()
  })

  it('restores the in-progress draft on the way back down', () => {
    const h = freshHistory()
    h.push('one')
    h.push('two')
    expect(h.prev('half-typed')).toBe('two')
    expect(h.prev('half-typed')).toBe('one')
    expect(h.next()).toBe('two')
    expect(h.next()).toBe('half-typed')
  })

  it('returns null from prev when there is no history, and from next at the draft', () => {
    const h = freshHistory()
    expect(h.prev('x')).toBeNull()
    expect(h.next()).toBeNull()
  })

  it('rewinds to the live draft after a submit', () => {
    const h = freshHistory()
    h.push('one')
    h.push('two')
    h.prev('')
    h.push('three')
    // A fresh push puts the cursor back at the draft, so Up starts from newest.
    expect(h.prev('')).toBe('three')
  })
})
