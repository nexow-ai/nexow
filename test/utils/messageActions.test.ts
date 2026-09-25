// @vitest-environment node
// Which menu items a private message offers. The server (0155) refuses
// anything outside its windows whatever a client shows; this keeps the menu
// from offering what would only be refused.

import { describe, it, expect } from 'vitest'
import { EDIT_WINDOW_MS, UNSEND_WINDOW_MS, messageActions } from '~/utils/community/messageActions'

const NOW = Date.UTC(2026, 8, 25, 12, 0, 0)
const ago = (ms: number) => new Date(NOW - ms).toISOString()

describe('messageActions', () => {
  it('lets the author edit and take back a fresh text message', () => {
    expect(messageActions({ senderId: 'me', createdAt: ago(60_000), body: 'hi' }, 'me', NOW)).toEqual({
      copy: true, edit: true, deleteForMe: true, deleteForEveryone: true
    })
  })

  it('offers someone else\'s message only to copy and hide', () => {
    expect(messageActions({ senderId: 'them', createdAt: ago(1000), body: 'hi' }, 'me', NOW)).toEqual({
      copy: true, edit: false, deleteForMe: true, deleteForEveryone: false
    })
  })

  it('closes editing after 15 minutes and taking back after 48 hours', () => {
    const late = messageActions({ senderId: 'me', createdAt: ago(EDIT_WINDOW_MS + 1), body: 'hi' }, 'me', NOW)
    expect(late.edit).toBe(false)
    expect(late.deleteForEveryone).toBe(true)
    const old = messageActions({ senderId: 'me', createdAt: ago(UNSEND_WINDOW_MS + 1), body: 'hi' }, 'me', NOW)
    expect(old.deleteForEveryone).toBe(false)
    expect(old.deleteForMe).toBe(true)
  })

  it('has nothing to copy or edit in a photo, a sticker, or a deleted message', () => {
    expect(messageActions({ senderId: 'me', createdAt: ago(1000), body: '' }, 'me', NOW)).toMatchObject({ copy: false, edit: false })
    expect(messageActions({ senderId: 'me', createdAt: ago(1000), body: 'https://static.klipy.com/a.gif#sticker' }, 'me', NOW)).toMatchObject({ copy: false, edit: false })
    expect(messageActions({ senderId: 'me', createdAt: ago(1000), body: '', deletedAt: ago(10) }, 'me', NOW)).toEqual({
      copy: false, edit: false, deleteForMe: true, deleteForEveryone: false
    })
  })

  it('offers nothing but hiding to a signed-out viewer', () => {
    expect(messageActions({ senderId: 'me', createdAt: ago(1000), body: 'hi' }, null, NOW)).toMatchObject({
      edit: false, deleteForEveryone: false
    })
  })
})
