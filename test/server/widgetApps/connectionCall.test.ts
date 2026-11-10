// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'

const sink = vi.hoisted(() => ({ writeSinkRows: vi.fn(async (o: { rows: unknown[] }) => o.rows.length) }))
// The real module pulls in `pg` (whose Pool extends a CJS class vitest cannot
// re-wrap), so the sink is replaced whole rather than spread.
vi.mock('~~/server/utils/widgetApps/connectionSink', () => ({
  MAX_SINK_ROWS: 500,
  writeSinkRows: sink.writeSinkRows
}))

import { callDeployerConnection, openDeployerConnection } from '~~/server/utils/widgetApps/connectionCall'
import { isKeylessConnectionId } from '~~/server/utils/widgetApps/holds'

describe('keyless connection ids', () => {
  it('a public venue or wallet chain opens with no store lookup', async () => {
    expect(isKeylessConnectionId('binance')).toBe(true)
    expect(isKeylessConnectionId('metamask')).toBe(true)
    expect(isKeylessConnectionId('oanda')).toBe(false)
    const supabase = { from: vi.fn(() => { throw new Error('must not query') }) }
    const conn = await openDeployerConnection(supabase as never, 'u1', 'binance', {} as never)
    expect(conn).toEqual({ source: 'keyless', providerId: 'binance', environment: null, accountId: null, credentials: {} })
    expect(supabase.from).not.toHaveBeenCalled()
  })
})

describe('sinkInsert rows', () => {
  it('refuses a call with no rows array instead of inserting nothing', async () => {
    const conn = { source: 'cloud' as const, providerId: 'postgres', environment: null, accountId: null, credentials: { host: 'h' } }
    await expect(callDeployerConnection({ conn, method: 'sinkInsert', deploymentId: 'dep-1', params: { table: 'alerts' } })).rejects.toThrow('params.rows')
  })

  it('keeps a converted bot\'s bot_id, fired_at and payload text, and shapes bare signals', async () => {
    const conn = { source: 'cloud' as const, providerId: 'postgres', environment: null, accountId: null, credentials: { host: 'h' } }
    await callDeployerConnection({
      conn,
      method: 'sinkInsert',
      deploymentId: 'dep-1',
      now: 1_700_000_000_000,
      params: {
        table: 'alerts',
        rows: [
          { bot_id: 'bot-9', topic: 't1', fired_at: '2026-01-01T00:00:00.000Z', payload: '{"a":1}' },
          { topic: 't2', payload: { b: 2 } }
        ]
      }
    })
    const call = sink.writeSinkRows.mock.calls[0]![0] as { table: string; providerId: string; rows: Array<Record<string, unknown>> }
    expect(call.table).toBe('alerts')
    expect(call.providerId).toBe('postgres')
    expect(call.rows[0]).toEqual({ bot_id: 'bot-9', topic: 't1', fired_at: '2026-01-01T00:00:00.000Z', payload: '{"a":1}' })
    expect(call.rows[1]).toEqual({ bot_id: 'dep-1', topic: 't2', fired_at: new Date(1_700_000_000_000).toISOString(), payload: '{"b":2}' })
  })
})
