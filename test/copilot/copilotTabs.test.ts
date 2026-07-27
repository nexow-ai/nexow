// The open-thread tab strip's rules: what opening and closing a tab does to the list
// and to which thread has focus. Tabs are a view over conversations — nothing here
// deletes anything, and a closed thread stays reopenable from History.
import { describe, it, expect } from 'vitest'
import { closeTab, isTabIdList, sanitizeTabIds, withTab } from '~/copilot/copilotTabs'

describe('sanitizeTabIds', () => {
  it('keeps order while dropping duplicates, blanks and non-strings', () => {
    expect(sanitizeTabIds(['a', 'b', 'a', '', '  ', 3, null, 'c'])).toEqual(['a', 'b', 'c'])
  })

  it('treats anything that is not an array as an empty strip', () => {
    expect(sanitizeTabIds(undefined)).toEqual([])
    expect(sanitizeTabIds('a,b')).toEqual([])
    expect(sanitizeTabIds({ 0: 'a' })).toEqual([])
  })

  it('trims ids so a padded saved value still matches its conversation', () => {
    expect(sanitizeTabIds([' a ', 'a'])).toEqual(['a'])
  })
})

describe('isTabIdList', () => {
  it('accepts a string array and rejects everything else', () => {
    expect(isTabIdList([])).toBe(true)
    expect(isTabIdList(['a', 'b'])).toBe(true)
    expect(isTabIdList(['a', 1])).toBe(false)
    expect(isTabIdList('a')).toBe(false)
    expect(isTabIdList(null)).toBe(false)
  })
})

describe('withTab', () => {
  it('appends a thread that is not open yet', () => {
    expect(withTab(['a'], 'b')).toEqual(['a', 'b'])
  })

  // Reopening from History must FOCUS the existing tab, not add a second one — and
  // must not reorder the strip under the pointer mid-click.
  it('is a no-op for a thread that is already open', () => {
    expect(withTab(['a', 'b', 'c'], 'b')).toEqual(['a', 'b', 'c'])
  })

  it('normalizes a corrupted saved list on the way through', () => {
    expect(withTab(['a', 'a', 7 as unknown as string], 'b')).toEqual(['a', 'b'])
  })
})

describe('closeTab', () => {
  it('hands focus to the right-hand neighbour when closing the active tab', () => {
    expect(closeTab(['a', 'b', 'c'], 'b', 'b')).toEqual({ ids: ['a', 'c'], activeId: 'c' })
  })

  it('falls back to the left when the active tab was last', () => {
    expect(closeTab(['a', 'b', 'c'], 'c', 'c')).toEqual({ ids: ['a', 'b'], activeId: 'b' })
  })

  it('leaves focus alone when closing some other tab', () => {
    expect(closeTab(['a', 'b', 'c'], 'a', 'c')).toEqual({ ids: ['b', 'c'], activeId: 'c' })
  })

  // null tells the caller "nothing left to focus" — it starts a fresh thread so the
  // panel always has somewhere to type.
  it('reports no successor when the last tab closes', () => {
    expect(closeTab(['a'], 'a', 'a')).toEqual({ ids: [], activeId: null })
  })

  it('ignores a close for a thread that is not open', () => {
    expect(closeTab(['a', 'b'], 'zz', 'a')).toEqual({ ids: ['a', 'b'], activeId: 'a' })
  })

  // Closing a background thread must not drag focus off what the user is reading.
  it('keeps the active thread when a running background tab is closed', () => {
    expect(closeTab(['a', 'b', 'c'], 'c', 'a')).toEqual({ ids: ['a', 'b'], activeId: 'a' })
  })
})
