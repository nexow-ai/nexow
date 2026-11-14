// @vitest-environment node
//
// Room live sessions — the pure pieces: what a failed route call tells the user, where the
// recording puts the camera circle, and how the rooms list orders a live room.

import { describe, expect, it } from 'vitest'
import { liveErrorCode } from '~/community/live/liveApi'
import { cameraCircle, coverSquare } from '~/community/live/liveRecording'
import { compareRooms, liveSessionIdOf, liveStartedAtOf } from '~/composables/community/useChatRooms'

describe('liveErrorCode', () => {
  it('maps the routes\' status messages', () => {
    expect(liveErrorCode({ statusMessage: 'live_unavailable', statusCode: 503 })).toBe('unavailable')
    expect(liveErrorCode({ data: { statusMessage: 'not_owner' }, statusCode: 403 })).toBe('notOwner')
    expect(liveErrorCode({ data: { statusMessage: 'main_room' } })).toBe('mainRoom')
    expect(liveErrorCode({ data: { statusMessage: 'not_live' }, statusCode: 409 })).toBe('notLive')
    expect(liveErrorCode({ data: { statusMessage: 'invalid_sources' } })).toBe('noSources')
  })

  it('falls back on the status, then on "failed"', () => {
    expect(liveErrorCode({ statusCode: 429 })).toBe('rateLimited')
    expect(liveErrorCode({ statusCode: 401 })).toBe('notSignedIn')
    expect(liveErrorCode({ statusCode: 500 })).toBe('failed')
    expect(liveErrorCode(new Error('offline'))).toBe('failed')
    expect(liveErrorCode(null)).toBe('failed')
  })
})

describe('the recording\'s layout', () => {
  it('puts the camera circle in the bottom-right corner, inside the frame', () => {
    const c = cameraCircle(1280, 720)
    expect(c.d).toBe(Math.round(720 * 0.22))
    expect(c.x + c.d).toBeLessThan(1280)
    expect(c.y + c.d).toBeLessThan(720)
    expect(c.x).toBeGreaterThan(1280 / 2)
  })

  it('crops the camera to a centred square', () => {
    expect(coverSquare(1280, 720)).toEqual({ sx: 280, sy: 0, size: 720 })
    expect(coverSquare(480, 640)).toEqual({ sx: 0, sy: 80, size: 480 })
  })
})

describe('rooms order', () => {
  const room = (over: Partial<{ kind: 'main' | 'public' | 'private'; liveStartedAt: string | null; lastMessageAt: string }>) => ({
    kind: 'public' as const,
    liveStartedAt: null,
    lastMessageAt: '2026-11-13T10:00:00Z',
    ...over
  })

  it('keeps Main first, then live rooms, then the latest activity', () => {
    const list = [
      room({ lastMessageAt: '2026-11-13T12:00:00Z' }),
      room({ liveStartedAt: '2026-11-13T09:00:00Z', lastMessageAt: '2026-11-13T09:00:00Z' }),
      room({ kind: 'main', lastMessageAt: '2026-11-01T00:00:00Z' })
    ]
    const sorted = [...list].sort(compareRooms)
    expect(sorted[0]!.kind).toBe('main')
    expect(sorted[1]!.liveStartedAt).not.toBeNull()
    expect(sorted[2]!.lastMessageAt).toBe('2026-11-13T12:00:00Z')
  })

  it('reads the live columns, or nothing on a database without them', () => {
    expect(liveStartedAtOf({ live_started_at: '2026-11-13T09:00:00Z' })).toBe('2026-11-13T09:00:00Z')
    expect(liveStartedAtOf({})).toBeNull()
    expect(liveSessionIdOf({ live_session_id: 's1' })).toBe('s1')
    expect(liveSessionIdOf({ live_session_id: null })).toBeNull()
  })
})
