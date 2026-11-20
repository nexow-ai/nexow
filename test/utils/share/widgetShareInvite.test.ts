// @vitest-environment node
// A widget sent privately, read as an invitation. The three surfaces that show
// it (inbox row, message card, toast) all ask these functions, so what they
// promise is what keeps the surfaces agreeing:
//
//   * a refusal is the viewer's own doing and outranks "the row is gone" — the
//     row IS gone after a refusal, and saying "no longer available" to the
//     person who just declined would read as a failure;
//   * a row that cannot be re-read keeps its last known state;
//   * only the recipient of a pending invitation can add or decline it.

import { describe, it, expect, vi } from 'vitest'
import {
  INVITE_MEMORY_CAP,
  inviteActions,
  inviteFromRow,
  inviteRole,
  inviteStatus,
  parseInviteIds,
  placeWithRetry,
  rememberInviteId,
  type PlaceOutcome,
  type WidgetInvitePerson
} from '~/utils/share/widgetShareInvite'

const row = {
  id: 's1',
  sender_id: 'alice',
  recipient_id: 'me',
  title: '  Revenue monitor ',
  created_at: '2026-11-19T10:00:00Z',
  accepted_at: null,
  accepted_widget_id: null
}
const alice: WidgetInvitePerson = { id: 'alice', username: 'alice', display_name: 'Alice', avatar_url: null }

describe('inviteFromRow', () => {
  it('joins the row to its people and keeps only an https icon', () => {
    const invite = inviteFromRow(row, new Map([['alice', alice]]), { kind: 'image', url: 'https://cdn/x.jpg' })
    expect(invite).toMatchObject({
      id: 's1',
      title: 'Revenue monitor',
      iconUrl: 'https://cdn/x.jpg',
      sender: alice,
      recipient: null,
      acceptedWidgetId: null
    })
    expect(inviteFromRow(row, new Map(), { url: 'javascript:alert(1)' }).iconUrl).toBeNull()
    expect(inviteFromRow(row, new Map(), null).iconUrl).toBeNull()
  })
})

describe('inviteStatus', () => {
  const pending = { acceptedWidgetId: null }
  const added = { acceptedWidgetId: 'w9' }

  it('reads the row: pending until a copy exists', () => {
    expect(inviteStatus('ready', pending, false)).toBe('pending')
    expect(inviteStatus('ready', added, false)).toBe('added')
  })

  it('puts the viewer\'s own refusal before "the row is gone"', () => {
    expect(inviteStatus('gone', null, true)).toBe('declined')
    expect(inviteStatus('gone', pending, true)).toBe('declined')
  })

  it('calls a missing row unavailable — taken back, declined elsewhere or never theirs', () => {
    expect(inviteStatus('gone', null, false)).toBe('unavailable')
    expect(inviteStatus('ready', null, false)).toBe('unavailable')
  })

  it('keeps the last known state through a reload or a failed re-read', () => {
    expect(inviteStatus('loading', added, false)).toBe('added')
    expect(inviteStatus('error', pending, false)).toBe('pending')
    expect(inviteStatus('loading', null, false)).toBe('loading')
    expect(inviteStatus(undefined, null, false)).toBe('loading')
    expect(inviteStatus('error', null, false)).toBe('error')
  })
})

describe('inviteRole / inviteActions', () => {
  const invite = { senderId: 'alice', recipientId: 'me' }

  it('tells the two parties apart, and anyone else from both', () => {
    expect(inviteRole(invite, 'me')).toBe('recipient')
    expect(inviteRole(invite, 'alice')).toBe('sender')
    expect(inviteRole(invite, 'mallory')).toBeNull()
    expect(inviteRole(null, 'me')).toBeNull()
    expect(inviteRole(invite, null)).toBeNull()
  })

  it('offers add / open / decline only to the recipient of a pending invitation', () => {
    expect(inviteActions('pending', 'recipient')).toEqual(['add', 'preview', 'decline'])
    expect(inviteActions('added', 'recipient')).toEqual(['open'])
    for (const status of ['declined', 'unavailable', 'loading', 'error'] as const) {
      expect(inviteActions(status, 'recipient')).toEqual([])
    }
  })

  it('gives the sender a look at what they sent, never an answer', () => {
    expect(inviteActions('pending', 'sender')).toEqual(['view'])
    expect(inviteActions('added', 'sender')).toEqual(['view'])
    expect(inviteActions('unavailable', 'sender')).toEqual([])
    expect(inviteActions('pending', null)).toEqual([])
  })
})

describe('remembered ids', () => {
  it('reads only a list of strings, whatever is in storage', () => {
    expect(parseInviteIds('["a","b","a",3,null,""]')).toEqual(['a', 'b'])
    expect(parseInviteIds('{"a":1}')).toEqual([])
    expect(parseInviteIds('not json')).toEqual([])
    expect(parseInviteIds(null)).toEqual([])
  })

  it('remembers an id once, and returns the same list when nothing changes', () => {
    const ids = ['a']
    expect(rememberInviteId(ids, 'a')).toBe(ids)
    expect(rememberInviteId(ids, '')).toBe(ids)
    expect(rememberInviteId(ids, 'b')).toEqual(['a', 'b'])
  })

  it('forgets the oldest past the cap', () => {
    const full = Array.from({ length: INVITE_MEMORY_CAP }, (_, i) => `id-${i}`)
    const next = rememberInviteId(full, 'new')
    expect(next).toHaveLength(INVITE_MEMORY_CAP)
    expect(next[0]).toBe('id-1')
    expect(next.at(-1)).toBe('new')
  })
})

describe('placeWithRetry', () => {
  function clock() {
    let t = 0
    return { now: () => t, wait: async (ms: number) => { t += ms } }
  }

  it('retries while the copy is still replicating, then lands', async () => {
    const answers: PlaceOutcome[] = ['missing', 'blocked', 'placed']
    const place = vi.fn(async () => answers.shift()!)
    expect(await placeWithRetry(place, { ...clock(), timeoutMs: 5000, intervalMs: 600 })).toBe('placed')
    expect(place).toHaveBeenCalledTimes(3)
  })

  it('treats a thrown read as a retry, not a verdict', async () => {
    const place = vi.fn<() => Promise<PlaceOutcome>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('focused')
    expect(await placeWithRetry(place, clock())).toBe('focused')
  })

  it('gives up when the window closes, with the last answer', async () => {
    const place = vi.fn(async (): Promise<PlaceOutcome> => 'missing')
    expect(await placeWithRetry(place, { ...clock(), timeoutMs: 1200, intervalMs: 600 })).toBe('missing')
    expect(place).toHaveBeenCalledTimes(3)
  })
})
