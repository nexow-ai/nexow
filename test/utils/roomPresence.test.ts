// @vitest-environment node
//
// fetchOnlineCounts: the batched "who's active in these rooms" lookup shared
// by useChatRooms and useChatRoomDirectory, so a card list reads online
// counts from one query instead of one presence channel per card.

import { describe, it, expect } from 'vitest'
import { fetchOnlineCounts } from '~/utils/community/roomPresence'

interface PresenceRow { room_id: string, last_active_at: string }

function fakeSupabase(rows: PresenceRow[]) {
  let capturedIds: string[] = []
  let capturedCutoff = ''
  const client = {
    from: (_table: string) => ({
      select: (_cols: string) => ({
        in: (_col: string, ids: string[]) => {
          capturedIds = ids
          return {
            gt: (_col2: string, cutoff: string) => {
              capturedCutoff = cutoff
              return Promise.resolve({ data: rows.filter((r) => r.last_active_at > cutoff), error: null })
            }
          }
        }
      })
    })
  }
  return { client, getCapturedIds: () => capturedIds, getCapturedCutoff: () => capturedCutoff }
}

describe('fetchOnlineCounts', () => {
  it('returns an empty map without querying when given no room ids', async () => {
    const { client } = fakeSupabase([])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const counts = await fetchOnlineCounts(client as any, [])
    expect(counts.size).toBe(0)
  })

  it('tallies presence rows per room, ignoring rows outside the window', async () => {
    const { client, getCapturedIds } = fakeSupabase([
      { room_id: 'r1', last_active_at: '9999-01-01T00:00:00.000Z' },
      { room_id: 'r1', last_active_at: '9999-01-01T00:00:01.000Z' },
      { room_id: 'r2', last_active_at: '9999-01-01T00:00:00.000Z' }
    ])

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const counts = await fetchOnlineCounts(client as any, ['r1', 'r2', 'r3'])

    expect(counts.get('r1')).toBe(2)
    expect(counts.get('r2')).toBe(1)
    expect(counts.has('r3')).toBe(false)
    expect(getCapturedIds()).toEqual(['r1', 'r2', 'r3'])
  })

  it('passes a cutoff roughly 2 minutes in the past', async () => {
    const { client, getCapturedCutoff } = fakeSupabase([])
    const before = Date.now()

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await fetchOnlineCounts(client as any, ['r1'])

    const cutoffMs = Date.parse(getCapturedCutoff())
    expect(before - cutoffMs).toBeGreaterThanOrEqual(2 * 60_000 - 1000)
    expect(before - cutoffMs).toBeLessThan(2 * 60_000 + 5000)
  })
})
