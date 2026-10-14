// Inbound sharing state. The share sheet hands us a payload once and never
// again, so the two things pinned here are the ways it can be lost: a share
// sheet that puts the link somewhere other than `url`, and a sign-in round trip
// that drops the query string (OAuth) or the whole route (email confirmation).

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { sharePayloadFromQuery, useShareTarget } from '~/composables/community/useShareTarget'

const { navigateToMock, routeMock } = vi.hoisted(() => ({
  navigateToMock: vi.fn(),
  routeMock: { path: '/' }
}))

mockNuxtImport('navigateTo', () => navigateToMock)
mockNuxtImport('useRoute', () => () => routeMock)

describe('sharePayloadFromQuery', () => {
  it('takes the url param when the share sheet sends one', () => {
    expect(sharePayloadFromQuery({ url: 'https://youtu.be/abc', title: 'A video' }))
      .toEqual({ url: 'https://youtu.be/abc', title: 'A video' })
  })

  it('mines the url out of text — Android share sheets routinely leave url empty', () => {
    expect(sharePayloadFromQuery({ text: 'Look at this https://vm.tiktok.com/ZMabc/' }))
      .toEqual({ url: 'https://vm.tiktok.com/ZMabc/', text: 'Look at this https://vm.tiktok.com/ZMabc/' })
    expect(sharePayloadFromQuery({ title: 'https://example.com/a' }))
      .toEqual({ url: 'https://example.com/a' })
  })

  it('handles repeated params and returns null when there is no link at all', () => {
    expect(sharePayloadFromQuery({ url: ['https://example.com/a', 'https://example.com/b'] })?.url)
      .toBe('https://example.com/a')
    expect(sharePayloadFromQuery({ text: 'just some words' })).toBeNull()
    expect(sharePayloadFromQuery({})).toBeNull()
  })
})

describe('useShareTarget', () => {
  beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    routeMock.path = '/'
    vi.clearAllMocks()
  })

  it('stashes and restores a payload across a sign-in round trip', () => {
    const share = useShareTarget()
    share.stashPending({ url: 'https://youtu.be/abc', title: 'A video' })
    expect(share.readPending()).toEqual({ url: 'https://youtu.be/abc', title: 'A video' })
    share.clearPending()
    expect(share.readPending()).toBeNull()
  })

  it('ignores a corrupt or urlless stash', () => {
    const share = useShareTarget()
    sessionStorage.setItem('nexow-share-pending', '{ not json')
    expect(share.readPending()).toBeNull()
    sessionStorage.setItem('nexow-share-pending', JSON.stringify({ title: 'no url' }))
    expect(share.readPending()).toBeNull()
  })

  // The stash used to live for the whole tab session, so a share abandoned on /share
  // bounced EVERY later ready boot on '/' (reload, account switch) back to the Share page.
  it('forgets a stash nobody came back for, instead of bouncing every later boot', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-10-13T10:00:00Z'))
      const share = useShareTarget()
      share.stashPending({ url: 'https://example.com/a', title: 'T' })

      // Inside the window (a slow email confirmation) it survives, without the bookkeeping.
      vi.setSystemTime(new Date('2026-10-13T10:20:00Z'))
      expect(share.readPending()).toEqual({ url: 'https://example.com/a', title: 'T' })

      // Past it: gone, and gone for good — no navigation, and the key is removed.
      vi.setSystemTime(new Date('2026-10-13T10:31:00Z'))
      expect(await share.resumePendingShare()).toBe(false)
      expect(navigateToMock).not.toHaveBeenCalled()
      expect(sessionStorage.getItem('nexow-share-pending')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a stash whose timestamp is in the future', () => {
    const share = useShareTarget()
    sessionStorage.setItem('nexow-share-pending', JSON.stringify({
      url: 'https://example.com/skew',
      at: Date.now() + 60_000
    }))
    expect(share.readPending()).toBeNull()
    expect(sessionStorage.getItem('nexow-share-pending')).toBeNull()
  })

  it('treats a stash from a build that did not timestamp it as expired', () => {
    const share = useShareTarget()
    sessionStorage.setItem('nexow-share-pending', JSON.stringify({ url: 'https://example.com/old' }))
    expect(share.readPending()).toBeNull()
    expect(sessionStorage.getItem('nexow-share-pending')).toBeNull()
  })

  it('remembers the last board so the next share is one tap', () => {
    const share = useShareTarget()
    expect(share.lastBoardId()).toBeNull()
    share.rememberBoard('board-9')
    expect(share.lastBoardId()).toBe('board-9')
  })

  it('resumes a stranded share back onto /share, but never loops on itself', async () => {
    const share = useShareTarget()
    expect(await share.resumePendingShare()).toBe(false)
    expect(navigateToMock).not.toHaveBeenCalled()

    share.stashPending({ url: 'https://example.com/a' })
    expect(await share.resumePendingShare()).toBe(true)
    expect(navigateToMock).toHaveBeenCalledWith('/share')

    navigateToMock.mockClear()
    routeMock.path = '/share'
    expect(await share.resumePendingShare()).toBe(false)
    expect(navigateToMock).not.toHaveBeenCalled()
  })
})
