// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import { recordBugReport } from '~~/server/utils/bugReports'

afterEach(() => { vi.restoreAllMocks() })

describe('recordBugReport', () => {
  it('returns the stored record with injected id/receivedAt/userAgent', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const report = recordBugReport(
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

  it('defaults a missing userAgent to null', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const report = recordBugReport(
      { title: 'X', description: 'Y', version: null, diagnostics: null },
      { id: 'id1', receivedAt: 2000 }
    )
    expect(report.userAgent).toBeNull()
  })
})
