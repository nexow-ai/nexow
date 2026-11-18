// @vitest-environment node
//
// Pure helpers behind the Gmail Fast Connector: address parsing, the thread/message
// mapping and the reply builder (header-injection guard, threading headers).

import { describe, it, expect, beforeAll } from 'vitest'
import { createError } from 'h3'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

const b64 = (s: string) => Buffer.from(s).toString('base64url')
const msg = (over: Record<string, unknown> = {}) => ({
  id: 'a1', threadId: 't1', internalDate: String(Date.UTC(2026, 10, 16, 9, 0, 0)), snippet: 'It&#39;s fine',
  labelIds: ['INBOX', 'UNREAD'],
  payload: {
    mimeType: 'multipart/alternative',
    headers: [
      { name: 'From', value: '"Pérez, Luis" <luis@x.es>' },
      { name: 'To', value: 'me@x.es, Ana <ana@x.es>' },
      { name: 'Subject', value: 'Hola' }
    ],
    parts: [
      { mimeType: 'text/plain', body: { data: b64('plain body') } },
      { mimeType: 'text/html', body: { data: b64('<p>html body</p>') } },
      { mimeType: 'application/pdf', filename: 'a.pdf', body: { size: 12, attachmentId: 'x' } }
    ]
  },
  ...over
})

describe('gmail helpers', () => {
  it('parseAddress handles names, quotes and bare addresses', async () => {
    const { parseAddress } = await import('~~/server/utils/gmail')
    expect(parseAddress('"Pérez, Luis" <luis@x.es>')).toEqual({ name: 'Pérez, Luis', email: 'luis@x.es' })
    expect(parseAddress('Ana <ana@x.es>')).toEqual({ name: 'Ana', email: 'ana@x.es' })
    expect(parseAddress('ana@x.es')).toEqual({ name: '', email: 'ana@x.es' })
    expect(parseAddress('garbage')).toEqual({ name: '', email: '' })
  })

  it('gmailId refuses ids that could alter the URL path', async () => {
    const { gmailId } = await import('~~/server/utils/gmail')
    expect(gmailId('18c4f0a1b2')).toBe('18c4f0a1b2')
    expect(() => gmailId('../x')).toThrow()
    expect(() => gmailId('ABC')).toThrow()
    expect(() => gmailId('')).toThrow()
  })

  it('maps a message: plain text preferred, recipients split, attachment listed', async () => {
    const { toMailMessage } = await import('~~/server/utils/gmail')
    const m = toMailMessage(msg() as never)
    expect(m).toMatchObject({ direction: 'inbound', fromName: 'Pérez, Luis', fromEmail: 'luis@x.es', text: 'plain body', read: false, subject: 'Hola' })
    expect(m.to).toEqual(['me@x.es', 'ana@x.es'])
    expect(m.attachments).toEqual([{ filename: 'a.pdf', contentType: 'application/pdf', size: 12 }])
  })

  it('falls back to html-as-text and decodes snippet entities', async () => {
    const { toMailMessage, toMailThread } = await import('~~/server/utils/gmail')
    const htmlOnly = msg({ payload: { mimeType: 'text/html', headers: [{ name: 'From', value: 'a@x.es' }], body: { data: b64('<style>p{}</style><p>Hi &amp; bye</p>') } } })
    expect(toMailMessage(htmlOnly as never).text).toBe('Hi & bye')
    const t = toMailThread('t1', [msg() as never])
    expect(t).toMatchObject({ id: 't1', counterpart: 'Pérez, Luis', unread: true, lastDirection: 'inbound', snippet: "It's fine" })
  })

  it('a SENT last message makes the counterpart the recipient', async () => {
    const { toMailThread } = await import('~~/server/utils/gmail')
    const t = toMailThread('t1', [msg({ labelIds: ['SENT'] }) as never])
    expect(t).toMatchObject({ lastDirection: 'outbound', counterpartEmail: 'me@x.es' })
  })

  it('buildReplyRaw threads the reply and strips header injection', async () => {
    const { buildReplyRaw } = await import('~~/server/utils/gmail')
    const raw = buildReplyRaw({ to: 'a@x.es\r\nBcc: evil@x.es', subject: 'Hola', text: 'ok', cc: ['c@x.es'], messageId: '<m1@x>', references: '<m0@x>' })
    const lines = raw.split('\r\n')
    expect(lines[0]).toBe('To: a@x.es Bcc: evil@x.es') // no new header line
    expect(lines.some((l) => l.startsWith('Bcc:'))).toBe(false)
    expect(raw).toContain('Cc: c@x.es')
    expect(raw).toContain('In-Reply-To: <m1@x>')
    expect(raw).toContain('References: <m0@x> <m1@x>')
    expect(raw).toContain(`=?UTF-8?B?${Buffer.from('Re: Hola').toString('base64')}?=`)
    expect(buildReplyRaw({ to: 'a@x.es', subject: 'Re: Hola', text: 'x' })).toContain(Buffer.from('Re: Hola').toString('base64'))
  })

  it('adapter mailListBody forwards only list fields', async () => {
    const { mailListBody } = await import('~/connections/providers/gmail')
    expect(mailListBody({ provider: 'gmail', connectionId: 'x', q: 'is:unread', limit: 5.7 })).toEqual({ op: 'list', q: 'is:unread', limit: 5 })
    expect(mailListBody({})).toEqual({ op: 'list' })
  })
})
