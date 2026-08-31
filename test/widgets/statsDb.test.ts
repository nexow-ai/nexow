// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import { appendStatsRollups, getStatsRollups, sweepStatsRetention, clearStatsFor, STATS_RETENTION_MS } from '~/widgets/db/statsDb'
import { deleteWidgetRecord } from '~/widgets/db'
import type { WidgetStatsRollup } from '~/widgets/stats/types'

const NOW = 1_700_000_000_000

function row(widgetId: string, ts: number, over: Partial<WidgetStatsRollup> = {}): WidgetStatsRollup {
  return {
    id: `${widgetId}:${ts}`,
    widgetId,
    ts,
    n: 12,
    cpuAvg: 25,
    cpuMax: 40,
    fpsAvg: 60,
    frameMaxMs: 12,
    heapAvg: 50_000_000,
    heapMax: 60_000_000,
    domAvg: 120,
    domMax: 130,
    stateBytes: 256,
    netReqs: 4,
    netInBytes: 4096,
    netOutBytes: 512,
    netLatAvg: 45,
    pausedPct: 0,
    ...over
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await clearStatsFor('w1')
  await clearStatsFor('w2')
})

describe('statsDb', () => {
  it('appends rollups and reads them back oldest-first, filtered by since', async () => {
    await appendStatsRollups([row('w1', NOW + 60_000), row('w1', NOW), row('w2', NOW)])

    const all = await getStatsRollups('w1', 0)
    expect(all.map((r) => r.ts)).toEqual([NOW, NOW + 60_000])

    const later = await getStatsRollups('w1', NOW + 1)
    expect(later.map((r) => r.ts)).toEqual([NOW + 60_000])
  })

  it('re-flushing a minute overwrites its row, never duplicates it', async () => {
    await appendStatsRollups([row('w1', NOW, { n: 3, cpuAvg: 10 })])
    await appendStatsRollups([row('w1', NOW, { n: 12, cpuAvg: 30 })])

    const rows = await getStatsRollups('w1', 0)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ n: 12, cpuAvg: 30 })
  })

  it('the retention sweep drops rows older than the 7-day window and keeps the rest', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const oldTs = NOW - STATS_RETENTION_MS - 60_000
    const freshTs = NOW - 60_000
    await appendStatsRollups([row('w1', oldTs), row('w1', freshTs)])

    await sweepStatsRetention()

    const rows = await getStatsRollups('w1', 0)
    expect(rows.map((r) => r.ts)).toEqual([freshTs])
  })

  it('clearStatsFor forgets one widget without touching another', async () => {
    await appendStatsRollups([row('w1', NOW), row('w2', NOW)])
    await clearStatsFor('w1')

    expect(await getStatsRollups('w1', 0)).toHaveLength(0)
    expect(await getStatsRollups('w2', 0)).toHaveLength(1)
  })

  it('deleting a widget cascades to its stats rows', async () => {
    await appendStatsRollups([row('w1', NOW), row('w2', NOW)])
    await deleteWidgetRecord('w1')

    expect(await getStatsRollups('w1', 0)).toHaveLength(0)
    expect(await getStatsRollups('w2', 0)).toHaveLength(1)
  })
})
