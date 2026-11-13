// @vitest-environment node
//
// server/utils/contactMail.ts — the contact-form notification sent through Cloudflare
// Email Sending. Two halves:
//
//   * buildContactMail is pure: plain text, to the routed inbox, from nexow.ai, with the
//     submitter as Reply-To. Everything submitter-controlled that reaches a HEADER (the
//     name rides in the subject, the address is the Reply-To) must not be able to carry a
//     CR/LF — that is header injection (`Bcc:` smuggled into the subject);
//   * sendContactMail is opt-in by binding and fire-and-forget: no binding is a quiet
//     no-op, the send rides event.waitUntil, and a failure is logged, never thrown.

import { describe, it, expect, vi, afterEach } from 'vitest'
import type { H3Event } from 'h3'
import type { ContactMessage } from '~~/server/utils/contact'
import {
  buildContactMail,
  headerSafe,
  headerAddress,
  CONTACT_MAIL_BINDING,
  CONTACT_MAIL_FROM,
  type ContactMail
} from '~~/server/utils/contactMail'

afterEach(() => { vi.restoreAllMocks() })

const record = (over: Partial<ContactMessage> = {}): ContactMessage => ({
  id: '7d1f0e5a-0000-4000-8000-000000000001',
  receivedAt: Date.UTC(2026, 10, 12, 9, 30),
  inbox: 'admin@nexow.ai',
  userAgent: 'Mozilla/5.0 (Test)',
  origin: 'https://nexow.ai',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  type: 'sales',
  message: 'We would like a team plan.\nFor twelve analysts.',
  ...over
})

describe('buildContactMail', () => {
  it('addresses a plain-text notice to the routed inbox, from nexow.studio, replying to the sender', () => {
    const mail = buildContactMail(record())!
    expect(mail.to).toBe('admin@nexow.ai')
    expect(mail.from).toEqual({ email: 'contact@nexow.studio', name: 'Nexow contact form' })
    expect(mail.from.email.endsWith('@nexow.studio')).toBe(true)
    expect(mail.replyTo).toBe('ada@example.com')
    expect(mail.subject).toBe('[Contact: sales] Ada Lovelace')
    // Plain text only — no html part at all.
    expect(mail).not.toHaveProperty('html')
    expect(mail.text).toContain('Name:      Ada Lovelace')
    expect(mail.text).toContain('Email:     ada@example.com')
    expect(mail.text).toContain('Received:  2026-11-12T09:30:00.000Z')
    expect(mail.text).toContain('Reference: 7d1f0e5a-0000-4000-8000-000000000001')
    expect(mail.text).toContain('Origin:    https://nexow.ai')
    // The message keeps its own line breaks.
    expect(mail.text).toContain('We would like a team plan.\nFor twelve analysts.')
    // Machine-sent: an auto-responder must not answer the submitter-chosen Reply-To.
    expect(mail.headers).toEqual({ 'Auto-Submitted': 'auto-generated' })
  })

  it('strips CR/LF from the name before it reaches the subject (no header injection)', () => {
    const mail = buildContactMail(record({ name: 'Ada\r\nBcc: victim@evil.test\r\n\r\nbody' }))!
    expect(mail.subject).not.toMatch(/[\r\n]/)
    expect(mail.subject).toBe('[Contact: sales] Ada Bcc: victim@evil.test body')
    // The body's Name line is one line too, so it cannot fake further fields.
    const nameLine = mail.text.split('\n').find((l) => l.startsWith('Name:'))!
    expect(nameLine).toBe('Name:      Ada Bcc: victim@evil.test body')
  })

  it('strips every other control character and Unicode line separator from the subject', () => {
    const mail = buildContactMail(record({ name: 'A\u0000d\u0007a\u2028\u2029\u0085\tL\u000bovelace' }))!
    expect(mail.subject).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/)
  })

  it('caps the subject length', () => {
    const mail = buildContactMail(record({ name: 'N'.repeat(500) }))!
    expect(mail.subject.length).toBeLessThanOrEqual(160)
    expect(mail.subject.startsWith('[Contact: sales] NNN')).toBe(true)
  })

  it('drops a Reply-To that could carry a header or a second address', () => {
    for (const email of [
      'ada@example.com\r\nBcc: victim@evil.test',
      'ada@example.com, victim@evil.test',
      'Ada <ada@example.com>',
      '"ada"@example.com',
      'ada@@example.com',
      'ada@example',
      'x'.repeat(250) + '@example.com'
    ]) {
      const mail = buildContactMail(record({ email }))!
      expect(mail, email).not.toHaveProperty('replyTo')
      expect(mail.text, email).toContain('could not be used as Reply-To')
    }
  })

  it('keeps a legitimate apostrophe address as Reply-To', () => {
    expect(buildContactMail(record({ email: "o'brien@example.com" }))!.replyTo).toBe("o'brien@example.com")
  })

  it('normalises CRLF in the message body and drops other control characters', () => {
    const mail = buildContactMail(record({ message: 'line one\r\nline two\rline three\u0000\u001b[31m red\ttab' }))!
    expect(mail.text).toContain('line one\nline two\nline three[31m red\ttab')
    expect(mail.text).not.toMatch(/\r/)
    expect(mail.text).not.toMatch(/[\u0000\u001b]/)
  })

  it('caps the body length, and marks the cut', () => {
    const mail = buildContactMail(record({ message: 'm'.repeat(10_000) }))!
    expect(mail.text).toContain('m'.repeat(4_000) + '…')
    expect(mail.text).not.toContain('m'.repeat(4_001))
  })

  it('returns null rather than mailing an unusable inbox', () => {
    expect(buildContactMail(record({ inbox: 'admin@nexow.ai\r\nBcc: x@y.z' }))).toBeNull()
    expect(buildContactMail(record({ inbox: '' }))).toBeNull()
  })
})

describe('headerSafe / headerAddress', () => {
  it('flattens to one trimmed line', () => {
    expect(headerSafe('  a\r\n\r\n  b\t c  ', 100)).toBe('a b c')
  })

  it('never leaves half a surrogate pair at the cut', () => {
    const out = headerSafe('x'.repeat(9) + '😀😀', 11)
    expect(out).toBe('x'.repeat(9) + '…')
  })

  it('accepts only a bare single address', () => {
    expect(headerAddress(' ada@example.com ')).toBe('ada@example.com')
    expect(headerAddress(null)).toBeNull()
    expect(headerAddress('ada@example.com\n')).toBe('ada@example.com') // trailing whitespace trimmed
    expect(headerAddress('ada@exa\nmple.com')).toBeNull()
  })
})

// ---- sendContactMail ----------------------------------------------------------------

interface FakeEvent {
  context: { cloudflare?: { env?: Record<string, unknown> } }
  waitUntil?: (p: Promise<unknown>) => void
}

function fakeEvent(binding?: unknown, withWaitUntil = true) {
  const pending: Promise<unknown>[] = []
  const event: FakeEvent = {
    context: binding === undefined ? {} : { cloudflare: { env: { [CONTACT_MAIL_BINDING]: binding } } }
  }
  if (withWaitUntil) event.waitUntil = (p) => { pending.push(p) }
  return { event: event as unknown as H3Event, pending }
}

/** A fresh module instance, so the "logged once" flag starts clear. */
async function freshMailer() {
  vi.resetModules()
  return await import('~~/server/utils/contactMail')
}

describe('sendContactMail', () => {
  it('hands the send to waitUntil with the built message', async () => {
    const { sendContactMail } = await freshMailer()
    const send = vi.fn(async (_mail: ContactMail) => ({ messageId: 'm1' }))
    const { event, pending } = fakeEvent({ send })

    expect(sendContactMail(event, record())).toBeUndefined()
    expect(pending).toHaveLength(1)
    await Promise.all(pending)

    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toEqual(buildContactMail(record()))
    expect(send.mock.calls[0]![0].from).toEqual(CONTACT_MAIL_FROM)
  })

  it('is a no-op without the binding, logging that once at debug level', async () => {
    const { sendContactMail } = await freshMailer()
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const binding of [undefined, null, {}, { send: 'not a function' }]) {
      const { event, pending } = fakeEvent(binding)
      expect(() => sendContactMail(event, record())).not.toThrow()
      expect(pending).toHaveLength(0)
    }
    expect(debug).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
  })

  it('logs a rejected send by code only, never rejecting what it hands waitUntil', async () => {
    const { sendContactMail } = await freshMailer()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = vi.fn(async () => {
      throw Object.assign(new Error('Sender domain not verified'), { code: 'E_SENDER_NOT_VERIFIED' })
    })
    const { event, pending } = fakeEvent({ send })

    sendContactMail(event, record())
    await expect(Promise.all(pending)).resolves.toBeDefined()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![1]).toEqual({ id: record().id, code: 'E_SENDER_NOT_VERIFIED' })
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ada@example.com')
  })

  it('survives a send() that throws synchronously, and a runtime with no waitUntil', async () => {
    const { sendContactMail } = await freshMailer()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = vi.fn(() => { throw new TypeError('boom') })
    const { event } = fakeEvent({ send }, false)

    expect(() => sendContactMail(event, record())).not.toThrow()
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
    expect(warn.mock.calls[0]![1]).toEqual({ id: record().id, code: 'TypeError' })
  })
})
