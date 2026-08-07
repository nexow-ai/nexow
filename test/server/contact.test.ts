// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import { recordContactMessage, inboxForContactType } from '~~/server/utils/contact'
import { validateContactBody, guardScope, FIELD_CAPS } from '~~/server/utils/requestGuards'

afterEach(() => { vi.restoreAllMocks() })

describe('inboxForContactType', () => {
  it('routes sales and partnership to the partners inbox', () => {
    expect(inboxForContactType('sales')).toBe('partners@nexow.ai')
    expect(inboxForContactType('partnership')).toBe('partners@nexow.ai')
  })

  it('routes support to the support inbox and everything else to hello', () => {
    expect(inboxForContactType('support')).toBe('support@nexow.ai')
    expect(inboxForContactType('other')).toBe('hello@nexow.ai')
  })
})

describe('recordContactMessage', () => {
  it('returns the stored record with the derived inbox and injected metadata', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const record = recordContactMessage(
      { name: 'Ada', email: 'ada@example.com', type: 'sales', message: 'Tell me about teams.' },
      { id: 'abc', receivedAt: 1000, userAgent: 'TestUA', origin: 'https://nexow.ai' }
    )
    expect(record).toEqual({
      id: 'abc',
      receivedAt: 1000,
      inbox: 'partners@nexow.ai',
      userAgent: 'TestUA',
      origin: 'https://nexow.ai',
      name: 'Ada',
      email: 'ada@example.com',
      type: 'sales',
      message: 'Tell me about teams.'
    })
  })

  it('defaults missing userAgent / origin to null', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const record = recordContactMessage(
      { name: 'Ada', email: 'ada@example.com', type: 'support', message: 'Help please.' },
      { id: 'id1', receivedAt: 2000 }
    )
    expect(record.userAgent).toBeNull()
    expect(record.origin).toBeNull()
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
