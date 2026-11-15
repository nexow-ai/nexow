// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { notificationPreferences, isPushCategory, PUSH_CATEGORIES } from '~/native/notificationPreferences'

describe('notification delivery preferences', () => {
  it('defaults noisy likes/follows off and preserves explicit opt-outs', () => {
    const prefs = notificationPreferences({ messages: false, likes: true, unknown: true })
    expect(prefs.messages).toBe(false)
    expect(prefs.likes).toBe(true)
    expect(prefs.follows).toBe(false)
    expect(Object.keys(prefs)).toHaveLength(PUSH_CATEGORIES.length)
    expect('unknown' in prefs).toBe(false)
  })
  it('accepts only supported categories and booleans', () => {
    expect(isPushCategory('messages')).toBe(true)
    expect(isPushCategory('trade')).toBe(false)
    expect(notificationPreferences({ likes: 'yes' }).likes).toBe(false)
  })
})
