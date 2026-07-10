import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  POST_EDIT_WINDOW_MS,
  formatPostEditRemaining,
  isPostEditable,
  postEditRemainingMs
} from '~/utils/postEditWindow'

describe('postEditWindow', () => {
  const now = Date.parse('2026-07-09T12:00:00.000Z')

  afterEach(() => {
    vi.useRealTimers()
  })

  it('treats a fresh post as editable for the full hour', () => {
    const createdAt = '2026-07-09T11:30:00.000Z'
    expect(isPostEditable(createdAt, now)).toBe(true)
    expect(postEditRemainingMs(createdAt, now)).toBe(30 * 60 * 1000)
    expect(formatPostEditRemaining(postEditRemainingMs(createdAt, now))).toBe('30m')
  })

  it('locks posts after one hour', () => {
    const createdAt = '2026-07-09T10:59:59.000Z'
    expect(isPostEditable(createdAt, now)).toBe(false)
    expect(postEditRemainingMs(createdAt, now)).toBe(0)
  })

  it('formats the last minute as 1m and the full window as 1h', () => {
    expect(formatPostEditRemaining(POST_EDIT_WINDOW_MS)).toBe('1h')
    expect(formatPostEditRemaining(30_000)).toBe('1m')
    expect(formatPostEditRemaining(0)).toBe('0m')
  })
})
