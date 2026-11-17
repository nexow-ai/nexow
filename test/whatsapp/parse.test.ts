// @vitest-environment node
//
// The pure half of the WhatsApp worker: a Baileys message → the row Nexow stores.

import { describe, it, expect } from 'vitest'
import { parseMessage, MAX_BODY } from '../../workers/whatsapp/service/parse'

const base = (over: Record<string, unknown> = {}, key: Record<string, unknown> = {}) => ({
  key: { id: 'ABC', remoteJid: '34600111222@s.whatsapp.net', fromMe: false, ...key },
  messageTimestamp: 1_800_000_000,
  pushName: 'Ana',
  message: { conversation: 'hola' },
  ...over
}) as never

describe('parseMessage', () => {
  it('parses a direct text message', () => {
    expect(parseMessage(base())).toMatchObject({
      waId: '34600111222', isGroup: false, wamid: 'ABC', fromMe: false, type: 'text', body: 'hola', chatName: 'Ana', author: ''
    })
  })

  it('own messages carry no chat name; group messages name the AUTHOR not the chat', () => {
    expect(parseMessage(base({}, { fromMe: true }))!.chatName).toBe('')
    const g = parseMessage(base({}, { remoteJid: '123-456@g.us', participant: '34611@s.whatsapp.net' }))!
    expect(g).toMatchObject({ isGroup: true, waId: '123-456', author: '34611', authorName: 'Ana', chatName: '' })
  })

  it('labels media with its caption or file name', () => {
    const img = parseMessage(base({ message: { imageMessage: { caption: 'sunset', mimetype: 'image/jpeg' } } }))!
    expect(img).toMatchObject({ type: 'image', body: '[Image] sunset' })
    const doc = parseMessage(base({ message: { documentMessage: { fileName: 'a.pdf' } } }))!
    expect(doc.body).toBe('[Document] a.pdf')
  })

  it('renders locations, contacts and polls as text', () => {
    expect(parseMessage(base({ message: { locationMessage: { degreesLatitude: 1, degreesLongitude: 2, name: 'Bar' } } }))!.body)
      .toBe('📍 Bar https://maps.google.com/?q=1,2')
    expect(parseMessage(base({ message: { contactMessage: { displayName: 'Luis', vcard: 'TEL;waid=34622:+34' } } }))!.body).toBe('👤 Luis +34622')
    expect(parseMessage(base({ message: { pollCreationMessage: { name: 'Lunch?', options: [{ optionName: 'Yes' }, { optionName: 'No' }] } } }))!.body)
      .toBe('📊 Lunch?\n• Yes\n• No')
  })

  it('skips statuses, channels, reactions and empty messages', () => {
    expect(parseMessage(base({}, { remoteJid: 'status@broadcast' }))).toBeNull()
    expect(parseMessage(base({}, { remoteJid: '123@newsletter' }))).toBeNull()
    expect(parseMessage(base({ message: { reactionMessage: { text: '👍' } } }))).toBeNull()
    expect(parseMessage(base({ message: null }))).toBeNull()
    expect(parseMessage(base({}, { id: undefined }))).toBeNull()
  })

  it('keeps LID chats addressable and prefers the phone-number alt', () => {
    const lid = parseMessage(base({}, { remoteJid: '9999@lid' }))!
    expect(lid.chatJid).toBe('9999@lid')
    const alt = parseMessage(base({}, { remoteJid: '9999@lid', remoteJidAlt: '34600111222@s.whatsapp.net' }))!
    expect(alt).toMatchObject({ waId: '34600111222', chatJid: '34600111222@s.whatsapp.net' })
  })

  it('caps very long bodies', () => {
    expect(parseMessage(base({ message: { conversation: 'x'.repeat(MAX_BODY + 500) } }))!.body).toHaveLength(MAX_BODY)
  })
})
