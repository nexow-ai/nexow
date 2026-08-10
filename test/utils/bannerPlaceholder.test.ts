// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { profileBannerPlaceholderStyle } from '~/utils/profile/bannerPlaceholder'

describe('profileBannerPlaceholderStyle', () => {
  it('returns a layered CSS gradient background', () => {
    const style = profileBannerPlaceholderStyle('ada-1')
    expect(style.backgroundImage).toContain('radial-gradient')
    expect(style.backgroundImage).toContain('linear-gradient')
    expect(style.backgroundImage).toContain('oklch(')
  })

  it('is deterministic for the same seed', () => {
    expect(profileBannerPlaceholderStyle('ada-1')).toEqual(profileBannerPlaceholderStyle('ada-1'))
  })

  it('varies across different seeds', () => {
    expect(profileBannerPlaceholderStyle('ada-1').backgroundImage)
      .not.toBe(profileBannerPlaceholderStyle('grace-2').backgroundImage)
  })

  it('falls back when the seed is empty', () => {
    expect(profileBannerPlaceholderStyle(null).backgroundImage).toContain('oklch(')
    expect(profileBannerPlaceholderStyle('').backgroundImage)
      .toBe(profileBannerPlaceholderStyle(null).backgroundImage)
  })
})
