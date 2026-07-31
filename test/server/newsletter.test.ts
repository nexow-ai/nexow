// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  recordNewsletterSignup,
  normalizeNewsletterSource,
  DEFAULT_NEWSLETTER_SOURCE
} from '~~/server/utils/newsletter'

afterEach(() => { vi.restoreAllMocks() })

describe('normalizeNewsletterSource', () => {
  it('keeps the slugs the marketing site sends', () => {
    expect(normalizeNewsletterSource('footer')).toBe('footer')
    expect(normalizeNewsletterSource('billing-waitlist')).toBe('billing-waitlist')
  })

  it('trims and lowercases', () => {
    expect(normalizeNewsletterSource('  Billing-Waitlist ')).toBe('billing-waitlist')
  })

  it('falls back when the tag is missing or not a string', () => {
    expect(normalizeNewsletterSource(undefined)).toBe(DEFAULT_NEWSLETTER_SOURCE)
    expect(normalizeNewsletterSource(null)).toBe(DEFAULT_NEWSLETTER_SOURCE)
    expect(normalizeNewsletterSource(42)).toBe(DEFAULT_NEWSLETTER_SOURCE)
    expect(normalizeNewsletterSource('')).toBe(DEFAULT_NEWSLETTER_SOURCE)
  })

  it('falls back rather than logging an attacker-shaped tag', () => {
    expect(normalizeNewsletterSource('a'.repeat(33))).toBe(DEFAULT_NEWSLETTER_SOURCE)
    expect(normalizeNewsletterSource('has spaces')).toBe(DEFAULT_NEWSLETTER_SOURCE)
    expect(normalizeNewsletterSource('-leading-dash')).toBe(DEFAULT_NEWSLETTER_SOURCE)
    expect(normalizeNewsletterSource('<script>')).toBe(DEFAULT_NEWSLETTER_SOURCE)
  })

  it('accepts a tag exactly at the length limit', () => {
    const max = 'a'.repeat(32)
    expect(normalizeNewsletterSource(max)).toBe(max)
  })
})

describe('recordNewsletterSignup', () => {
  it('keeps the source so the footer and the waitlist stay tellable apart', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const signup = recordNewsletterSignup(
      { email: 'ada@example.com', source: 'billing-waitlist' },
      { id: 'abc', receivedAt: 1000, userAgent: 'TestUA', origin: 'https://nexow.ai' }
    )
    expect(signup).toEqual({
      id: 'abc',
      receivedAt: 1000,
      userAgent: 'TestUA',
      origin: 'https://nexow.ai',
      email: 'ada@example.com',
      source: 'billing-waitlist'
    })
  })

  it('defaults missing userAgent / origin to null', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const signup = recordNewsletterSignup(
      { email: 'ada@example.com', source: 'footer' },
      { id: 'id1', receivedAt: 2000 }
    )
    expect(signup.userAgent).toBeNull()
    expect(signup.origin).toBeNull()
  })
})
