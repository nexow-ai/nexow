// This device's copy of the shared "refuses to be framed" list: what is kept, what
// drops a host again, and that broken storage never breaks a widget.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  hostOf,
  isKnownBlocked,
  rememberHostVerdict,
  resetKnownBlockedSitesForTests
} from '~/widgets/knownBlockedSites'

const KEY = 'nexow-known-blocked-sites'

beforeEach(() => {
  localStorage.removeItem(KEY)
  resetKnownBlockedSitesForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('knownBlockedSites', () => {
  it('keeps a host the server calls blocked, for any page on it', () => {
    rememberHostVerdict('https://News.Example.com/story', 'blocked')
    expect(isKnownBlocked('https://news.example.com/other')).toBe(true)
    expect(isKnownBlocked('https://example.com/')).toBe(false)
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(['news.example.com'])
  })

  it('survives a reload through storage', () => {
    rememberHostVerdict('https://news.example.com/', 'blocked')
    resetKnownBlockedSitesForTests()
    expect(isKnownBlocked('https://news.example.com/')).toBe(true)
  })

  it('drops a host that frames after all, or turned out mixed', () => {
    rememberHostVerdict('https://a.example.com/', 'blocked')
    rememberHostVerdict('https://b.example.com/', 'blocked')
    rememberHostVerdict('https://a.example.com/x', 'framable')
    rememberHostVerdict('https://b.example.com/y', 'mixed')
    expect(isKnownBlocked('https://a.example.com/')).toBe(false)
    expect(isKnownBlocked('https://b.example.com/')).toBe(false)
  })

  it('ignores an answer with no verdict, and anything that is not a URL', () => {
    rememberHostVerdict('https://a.example.com/', 'blocked')
    rememberHostVerdict('https://a.example.com/', undefined)
    rememberHostVerdict('not a url', 'blocked')
    expect(isKnownBlocked('https://a.example.com/')).toBe(true)
    expect(isKnownBlocked('not a url')).toBe(false)
    expect(hostOf('nope')).toBeNull()
  })

  it('stays bounded, newest first', () => {
    for (let i = 0; i < 320; i++) rememberHostVerdict(`https://site${i}.example.com/`, 'blocked')
    const hosts = JSON.parse(localStorage.getItem(KEY)!)
    expect(hosts).toHaveLength(300)
    expect(hosts[0]).toBe('site319.example.com')
    expect(isKnownBlocked('https://site0.example.com/')).toBe(false)
  })

  it('treats unreadable or unwritable storage as an empty list, never an error', () => {
    localStorage.setItem(KEY, '{not json')
    resetKnownBlockedSitesForTests()
    expect(isKnownBlocked('https://a.example.com/')).toBe(false)

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    expect(() => rememberHostVerdict('https://a.example.com/', 'blocked')).not.toThrow()
    expect(isKnownBlocked('https://a.example.com/')).toBe(true)
  })
})
