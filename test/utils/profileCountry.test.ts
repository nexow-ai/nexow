import { describe, expect, it } from 'vitest'
import { countryFlagEmoji, countryName, WORLD_EMOJI } from '~/utils/profile/country'

describe('countryFlagEmoji', () => {
  it('returns world emoji when code is unset', () => {
    expect(countryFlagEmoji(null)).toBe(WORLD_EMOJI)
    expect(countryFlagEmoji(undefined)).toBe(WORLD_EMOJI)
    expect(countryFlagEmoji('')).toBe(WORLD_EMOJI)
  })

  it('returns regional indicator flags for valid ISO codes', () => {
    expect(countryFlagEmoji('US')).toBe('🇺🇸')
    expect(countryFlagEmoji('gb')).toBe('🇬🇧')
  })

  it('falls back to world emoji for invalid codes', () => {
    expect(countryFlagEmoji('USA')).toBe(WORLD_EMOJI)
    expect(countryFlagEmoji('1A')).toBe(WORLD_EMOJI)
  })
})

describe('countryName', () => {
  it('resolves known country names', () => {
    expect(countryName('US')).toBe('United States')
    expect(countryName('es')).toBe('Spain')
  })

  it('returns null when unset or unknown', () => {
    expect(countryName(null)).toBeNull()
    expect(countryName('ZZ')).toBeNull()
  })
})
