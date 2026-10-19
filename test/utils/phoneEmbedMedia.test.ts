// @vitest-environment node
//
// The `phone` embed kind in ~/widgets/embedMedia: id validation (ownership is the
// server's call) and the equality the runtime uses to avoid re-mounting.

import { describe, it, expect } from 'vitest'
import { resolvePhoneEmbed, sameEmbeddedMedia } from '~/widgets/embedMedia'

const ID = '11111111-1111-4111-8111-111111111111'

describe('resolvePhoneEmbed', () => {
  it('builds the phone embed from a uuid, lower-cased, with a default title', () => {
    expect(resolvePhoneEmbed({ id: ID.toUpperCase() })).toEqual({
      kind: 'phone',
      provider: 'device',
      url: 'device:phone',
      title: 'Phone',
      phoneId: ID
    })
    expect(resolvePhoneEmbed({ id: ID, title: '  My phone ' }).title).toBe('My phone')
  })

  it('refuses anything that is not a uuid', () => {
    for (const id of ['', 'abc', 42, null, undefined, `${ID}x`, '../../etc']) {
      expect(() => resolvePhoneEmbed({ id })).toThrow(/Phone id/)
    }
  })
})

describe('sameEmbeddedMedia (phone)', () => {
  it('is equal for the same phone and different otherwise', () => {
    const a = resolvePhoneEmbed({ id: ID })
    expect(sameEmbeddedMedia(a, resolvePhoneEmbed({ id: ID }))).toBe(true)
    expect(sameEmbeddedMedia(a, resolvePhoneEmbed({ id: '22222222-2222-4222-8222-222222222222' }))).toBe(false)
    expect(sameEmbeddedMedia(a, null)).toBe(false)
  })
})
