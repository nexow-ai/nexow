import { describe, expect, it } from 'vitest'
import { NEXOW_SOCIALS } from '~/utils/socials'

describe('NEXOW_SOCIALS', () => {
  it('publishes the nine official profiles over https', () => {
    expect(NEXOW_SOCIALS.map(s => s.id)).toEqual([
      'x',
      'discord',
      'telegram',
      'tiktok',
      'instagram',
      'linkedin',
      'youtube',
      'skool',
      'github',
    ])
    for (const social of NEXOW_SOCIALS) {
      expect(new URL(social.href).protocol, social.label).toBe('https:')
    }
  })

  it('leaves Skool without a simple-icons name', () => {
    expect(NEXOW_SOCIALS.find(s => s.id === 'skool')?.icon).toBe('')
    expect(NEXOW_SOCIALS.filter(s => s.id !== 'skool').every(s => s.icon.startsWith('i-simple-icons-'))).toBe(true)
  })
})
