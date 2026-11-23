import { describe, expect, it } from 'vitest'
import { canPrefetchAhead } from '~/utils/network/prefetchAhead'

describe('canPrefetchAhead', () => {
  it('allows it on a normal connection, or with no signal at all', () => {
    expect(canPrefetchAhead({ effectiveType: '4g' })).toBe(true)
    expect(canPrefetchAhead({ effectiveType: '3g', saveData: false })).toBe(true)
    expect(canPrefetchAhead(undefined)).toBe(true)
    expect(canPrefetchAhead({})).toBe(true)
  })

  it('refuses it with Data Saver or on 2G', () => {
    expect(canPrefetchAhead({ effectiveType: '4g', saveData: true })).toBe(false)
    expect(canPrefetchAhead({ effectiveType: '2g' })).toBe(false)
    expect(canPrefetchAhead({ effectiveType: 'slow-2g' })).toBe(false)
  })
})
