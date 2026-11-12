// @vitest-environment node
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { recordBugReport } from '~~/server/utils/bugReports'
import { HEADER_COLUMN_MAX } from '~~/server/utils/inboundStore'
import { inboundFake, resetInboundFake } from './inboundDbFake'

vi.mock('~~/server/utils/supabaseService', async () => (await import('./inboundDbFake')).supabaseServiceMock())

beforeEach(() => { resetInboundFake() })
afterEach(() => { vi.restoreAllMocks() })

describe('recordBugReport', () => {
  it('returns the stored record with injected id/receivedAt/userAgent', async () => {
    const report = await recordBugReport(
      { title: 'Crash', description: 'It exploded', version: '1.0.0', diagnostics: 'Browser: X' },
      { id: 'abc', receivedAt: 1000, userAgent: 'TestUA' }
    )
    expect(report).toEqual({
      id: 'abc',
      receivedAt: 1000,
      userAgent: 'TestUA',
      title: 'Crash',
      description: 'It exploded',
      version: '1.0.0',
      diagnostics: 'Browser: X'
    })
  })

  it('defaults a missing userAgent to null', async () => {
    const report = await recordBugReport(
      { title: 'X', description: 'Y', version: null, diagnostics: null },
      { id: 'id1', receivedAt: 2000 }
    )
    expect(report.userAgent).toBeNull()
  })

  it('inserts one app_bug_reports row with the 0199 column names, and logs nothing', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    await recordBugReport(
      { title: 'Crash', description: 'It exploded', version: null, diagnostics: null },
      { id: 'abc', receivedAt: Date.UTC(2026, 10, 12), userAgent: 'U'.repeat(2000) }
    )
    expect(inboundFake.writes.map((w) => [w.table, w.op])).toEqual([['app_bug_reports', 'insert']])
    expect(inboundFake.tables.app_bug_reports).toEqual([{
      id: 'abc',
      received_at: '2026-11-12T00:00:00.000Z',
      title: 'Crash',
      description: 'It exploded',
      version: null,
      diagnostics: null,
      // A raw header: clipped to the column cap rather than failing the check.
      user_agent: 'U'.repeat(HEADER_COLUMN_MAX)
    }])
    expect(info).not.toHaveBeenCalled()
  })

  it('falls back to the [bug-report] log line when the table is missing (PGRST205)', async () => {
    inboundFake.migrated = false
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const report = await recordBugReport(
      { title: 'Crash', description: 'It exploded', version: '1.0.0', diagnostics: null },
      { id: 'abc', receivedAt: 1000 }
    )
    expect(info).toHaveBeenCalledTimes(1)
    expect(info.mock.calls[0]![0]).toBe('[bug-report]')
    expect(JSON.parse(String(info.mock.calls[0]![1]))).toEqual(report)
    expect(warn.mock.calls[0]![1]).toEqual({ code: 'PGRST205' })
    expect(JSON.stringify(warn.mock.calls)).not.toContain('It exploded')
  })

  it('falls back, without throwing, when there is no service key', async () => {
    inboundFake.noServiceKey = true
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(recordBugReport(
      { title: 'X', description: 'Y', version: null, diagnostics: null },
      { id: 'id1', receivedAt: 2000 }
    )).resolves.toMatchObject({ id: 'id1' })
    expect(info.mock.calls[0]![0]).toBe('[bug-report]')
  })
})
