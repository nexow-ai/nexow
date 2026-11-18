// @vitest-environment node
//
// The pure/validation half of the WhatsApp Fast Connector on the Nexow side: chat-id guard and
// the adapter's request shaping + row mapping.

import { describe, it, expect, beforeAll } from 'vitest'
import { createError } from 'h3'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

describe('whatsapp server helpers', () => {
  it('whatsappChatId accepts numbers and group ids only', async () => {
    const { whatsappChatId } = await import('~~/server/utils/whatsappLink')
    expect(whatsappChatId('34600111222')).toBe('34600111222')
    expect(whatsappChatId('120363-1234567')).toBe('120363-1234567')
    for (const bad of ['', '12', '../x', '3460011122; drop', 34600111222, undefined, 'a'.repeat(41)]) {
      expect(() => whatsappChatId(bad)).toThrow()
    }
  })
})

describe('whatsapp adapter', () => {
  it('shapes list/messages bodies and drops widget-side extras', async () => {
    const { chatsBody, messagesBody } = await import('~/connections/providers/whatsapp')
    expect(chatsBody({ provider: 'whatsapp', connectionId: 'x', q: 'ana', limit: 5.9 })).toEqual({ op: 'chats', q: 'ana', limit: 5 })
    expect(chatsBody({})).toEqual({ op: 'chats' })
    expect(messagesBody({ chat: '34600', limit: 10, before: '2026-11-17T00:00:00Z' })).toEqual({ op: 'messages', waId: '34600', limit: 10, before: '2026-11-17T00:00:00Z' })
    expect(() => messagesBody({})).toThrow(/chat id/)
  })

  it('maps rows to widget shapes, naming nameless chats', async () => {
    const { toChat, toMessage } = await import('~/connections/providers/whatsapp')
    expect(toChat({ waId: '34600', name: '', isGroup: false, lastMessageAt: null, lastPreview: '' }).name).toBe('+34600')
    expect(toChat({ waId: '1-2', name: '', isGroup: true, lastMessageAt: null, lastPreview: '' }).name).toBe('Group')
    expect(toMessage({ id: '1', waId: '34600', fromMe: true, author: '', authorName: '', type: 'text', body: 'hi', status: 'sent', sentAt: 'x' }))
      .toMatchObject({ chatId: '34600', text: 'hi', fromMe: true })
  })
})
