// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { appendEmojiPick, isImmediateSendPick } from '~/utils/community/emojiPick'

describe('appendEmojiPick', () => {
  it('concatenates emoji and emoji-art stickers with no extra space', () => {
    expect(appendEmojiPick('hi', '🔥', 'emoji')).toBe('hi🔥')
    expect(appendEmojiPick('', '🚀🌕', 'sticker')).toBe('🚀🌕')
  })

  it('inserts GIF and image-sticker URLs as their own token', () => {
    expect(appendEmojiPick('look', 'https://t.test/a.gif', 'gif')).toBe('look https://t.test/a.gif')
    expect(appendEmojiPick('look ', 'https://t.test/a.gif', 'gif')).toBe('look https://t.test/a.gif')
    expect(appendEmojiPick('', 'https://app.test/stickers/star.svg', 'gif')).toBe('https://app.test/stickers/star.svg')
  })
})

describe('isImmediateSendPick', () => {
  it('sends stickers and GIFs as the message, not into the draft', () => {
    expect(isImmediateSendPick('emoji')).toBe(false)
    expect(isImmediateSendPick('sticker')).toBe(true)
    expect(isImmediateSendPick('gif')).toBe(true)
  })
})
