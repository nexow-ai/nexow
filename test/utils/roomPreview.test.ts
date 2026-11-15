// @vitest-environment node
//
// Room previews: the bracketed tokens the database writes for media and live messages are
// shown as words; real text (including text that merely contains a bracket) is left alone.

import { describe, expect, it } from 'vitest'
import { roomPreviewKey } from '~/utils/community/roomPreview'

describe('roomPreviewKey', () => {
  it('names every token the database writes', () => {
    expect(roomPreviewKey('[image]')).toBe('community.chat.previews.image')
    expect(roomPreviewKey('[video]')).toBe('community.chat.previews.video')
    expect(roomPreviewKey('[gif]')).toBe('community.chat.previews.gif')
    expect(roomPreviewKey('[live]')).toBe('community.chat.live.preview')
  })

  it('leaves real text alone', () => {
    expect(roomPreviewKey('see [image] above')).toBeNull()
    expect(roomPreviewKey('hello')).toBeNull()
    expect(roomPreviewKey(null)).toBeNull()
    expect(roomPreviewKey('')).toBeNull()
  })
})
