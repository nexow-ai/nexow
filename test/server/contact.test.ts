// @vitest-environment node
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { recordContactMessage, inboxForContactType, contactRow } from '~~/server/utils/contact'
import { validateContactBody, guardScope, FIELD_CAPS } from '~~/server/utils/requestGuards'
import { HEADER_COLUMN_MAX } from '~~/server/utils/inboundStore'
import { inboundFake, resetInboundFake } from './inboundDbFake'

vi.mock('~~/server/utils/supabaseService', async () => (await import('./inboundDbFake')).supabaseServiceMock())

beforeEach(() => { resetInboundFake() })
afterEach(() => { vi.restoreAllMocks() })

const input = () => ({ name: 'Ada', email: 'ada@example.com', type: 'sales' as const, message: 'Tell me about teams.' })

describe('inboxForContactType', () => {
  it('routes every inquiry type to the admin inbox, the only one that exists', () => {
    for (const type of ['support', 'sales', 'partnership', 'other'] as const) {
      expect(inboxForContactType(type)).toBe('admin@nexow.ai')
    }
  })
})

describe('recordContactMessage', () => {
  it('returns the stored record with the derived inbox and injected metadata', async () => {
    const record = await recordContactMessage(
      input(),
      { id: 'abc', receivedAt: 1000, userAgent: 'TestUA', origin: 'https://nexow.ai' }
    )
    expect(record).toEqual({
      id: 'abc',
      receivedAt: 1000,
      inbox: 'admin@nexow.ai',
      userAgent: 'TestUA',
      origin: 'https://nexow.ai',
      name: 'Ada',
      email: 'ada@example.com',
      type: 'sales',
      message: 'Tell me about teams.'
    })
  })

  it('defaults missing userAgent / origin to null', async () => {
    const record = await recordContactMessage(
      { ...input(), type: 'support', message: 'Help please.' },
      { id: 'id1', receivedAt: 2000 }
    )
    expect(record.userAgent).toBeNull()
    expect(record.origin).toBeNull()
  })

  it('inserts one contact_messages row with the 0199 column names, and logs nothing', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await recordContactMessage(
      input(),
      { id: '7d1f0e5a-0000-4000-8000-000000000001', receivedAt: Date.UTC(2026, 10, 12, 9, 30), userAgent: 'TestUA', origin: 'https://nexow.ai' }
    )
    expect(inboundFake.writes).toHaveLength(1)
    expect(inboundFake.writes[0]).toMatchObject({ table: 'contact_messages', op: 'insert' })
    expect(inboundFake.tables.contact_messages).toEqual([{
      id: '7d1f0e5a-0000-4000-8000-000000000001',
      received_at: '2026-11-12T09:30:00.000Z',
      inbox: 'admin@nexow.ai',
      type: 'sales',
      name: 'Ada',
      email: 'ada@example.com',
      message: 'Tell me about teams.',
      user_agent: 'TestUA',
      origin: 'https://nexow.ai'
    }])
    expect(info).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('falls back to the [contact] log line when the table is not migrated yet (PGRST205)', async () => {
    // Deploys ship before migrations: the route must keep working, and the message must
    // still be recoverable from the logs.
    inboundFake.migrated = false
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const record = await recordContactMessage(input(), { id: 'abc', receivedAt: 1000 })

    expect(record.id).toBe('abc')
    expect(info).toHaveBeenCalledTimes(1)
    expect(info.mock.calls[0]![0]).toBe('[contact]')
    expect(JSON.parse(String(info.mock.calls[0]![1]))).toEqual(record)
    // The warning names the error code — and never repeats the payload.
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![1]).toEqual({ code: 'PGRST205' })
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ada@example.com')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Tell me about teams.')
  })

  it('falls back when the deploy has no service key, without throwing', async () => {
    inboundFake.noServiceKey = true
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(recordContactMessage(input(), { id: 'abc', receivedAt: 1000 })).resolves.toMatchObject({ id: 'abc' })
    expect(info.mock.calls[0]![0]).toBe('[contact]')
    expect(warn.mock.calls[0]![1]).toEqual({ code: 'no-service-key' })
  })

  it('falls back on any other insert error, and when the request itself throws', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    inboundFake.failWith = '23514' // a check violation
    await expect(recordContactMessage(input(), { id: 'a', receivedAt: 1 })).resolves.toMatchObject({ id: 'a' })
    expect(warn.mock.calls.at(-1)![1]).toEqual({ code: '23514' })

    inboundFake.failWith = null
    inboundFake.throwOnWrite = true
    await expect(recordContactMessage(input(), { id: 'b', receivedAt: 2 })).resolves.toMatchObject({ id: 'b' })
    expect(warn.mock.calls.at(-1)![1]).toEqual({ code: 'TypeError' })
    expect(info).toHaveBeenCalledTimes(2)
  })
})

describe('contactRow', () => {
  const record = (over: Record<string, unknown> = {}) => ({
    id: 'abc', receivedAt: 0, inbox: 'admin@nexow.ai', userAgent: null, origin: null,
    ...input(), ...over
  }) as Parameters<typeof contactRow>[0]

  it('clips the unbounded header columns to the 0199 cap', () => {
    const row = contactRow(record({ userAgent: 'U'.repeat(5000), origin: 'https://' + 'o'.repeat(5000) }))
    expect(row.user_agent).toHaveLength(HEADER_COLUMN_MAX)
    expect(row.origin).toHaveLength(HEADER_COLUMN_MAX)
  })

  it('never cuts a surrogate pair in half at the cap', () => {
    const row = contactRow(record({ userAgent: 'x'.repeat(HEADER_COLUMN_MAX - 1) + '😀' }))
    expect(row.user_agent).toBe('x'.repeat(HEADER_COLUMN_MAX - 1))
  })

  it('repairs a NUL, which Postgres text cannot hold, instead of losing the row', () => {
    const row = contactRow(record({ message: 'before\u0000after, long enough' }))
    expect(row.message).toBe('before\ufffdafter, long enough')
    expect(row.message).toHaveLength('before\u0000after, long enough'.length)
  })
})

describe('validateContactBody', () => {
  it('accepts a normal submission', () => {
    expect(validateContactBody({
      name: 'Ada',
      email: 'ada@example.com',
      type: 'support',
      message: 'Something is broken.'
    })).toBeNull()
  })

  it('rejects an over-long message with 413', () => {
    const violation = validateContactBody({ message: 'x'.repeat(FIELD_CAPS.contactMessage + 1) })
    expect(violation?.statusCode).toBe(413)
    expect(violation?.message).toContain('message')
  })

  it('rejects an over-long name', () => {
    expect(validateContactBody({ name: 'x'.repeat(FIELD_CAPS.contactName + 1) })?.statusCode).toBe(413)
  })
})

describe('guardScope', () => {
  it('maps the contact form to the community scope', () => {
    expect(guardScope('/api/contact')).toBe('community')
  })
})
