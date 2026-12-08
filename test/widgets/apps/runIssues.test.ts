// @vitest-environment node
//
// A backend's runtime failures, read back from its own runs: the build only loads a backend,
// so a route that throws on every call reached nobody (x-dev: 110 failed calls in a day).
import { describe, it, expect } from 'vitest'
import { backendRunIssueLine, backendRunIssues } from '~/widgets/apps/runIssues'

const run = (trigger: string, name: string, status: 'ok' | 'error' | 'timeout', error: string | null = null, at = '2026-12-07T12:00:00Z') =>
  ({ trigger, name, status, error, started_at: at })

describe('backendRunIssues', () => {
  it('groups failures by handler, worst first, with the newest message', () => {
    const issues = backendRunIssues([
      run('api', 'get-history', 'error', "Cannot read properties of undefined (reading 'ts')"),
      run('api', 'get-current', 'error', 'TypeError: rows.map is not a function'),
      run('api', 'get-history', 'error', 'older'),
      run('api', 'get-current', 'ok'),
      run('job', 'poll', 'ok')
    ])
    expect(issues).toEqual([
      { kind: 'route', name: 'get-history', error: "Cannot read properties of undefined (reading 'ts')", failed: 2, total: 2 },
      { kind: 'route', name: 'get-current', error: 'TypeError: rows.map is not a function', failed: 1, total: 2 }
    ])
    expect(backendRunIssueLine(issues[0]!)).toBe('Backend route "get-history" throws when it runs (2 of its last 2 runs): Cannot read properties of undefined (reading \'ts\')')
  })

  it('counts a job timeout, and ignores agent runs', () => {
    const issues = backendRunIssues([run('job', 'poll', 'timeout'), run('agent', 'analyst', 'error', 'boom')])
    expect(issues).toEqual([{ kind: 'job', name: 'poll', error: 'timed out', failed: 1, total: 1 }])
  })

  it('leaves out what a code fix cannot change, and runs from before this deployment', () => {
    expect(backendRunIssues([
      run('api', 'a', 'error', 'deployment not found'),
      run('api', 'b', 'error', 'Missing secret EXCHANGE_KEY'),
      run('api', 'c', 'error', 'TypeError: x is not a function', '2026-12-01T00:00:00Z')
    ], '2026-12-07T00:00:00Z')).toEqual([])
  })

  it('caps the list', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].map((n) => run('api', n, 'error', 'TypeError: boom'))
    expect(backendRunIssues(many)).toHaveLength(3)
  })

  it('a route refusing bad input is not broken; the same refusal on every call is', () => {
    const refusal = 'El precio objetivo debe ser un número positivo.'
    expect(backendRunIssues([run('api', 'create-alert', 'error', refusal)])).toEqual([])
    expect(backendRunIssues([run('job', 'check', 'error', refusal)])).toHaveLength(1)
    const repeated = [1, 2, 3].map(() => run('api', 'create-alert', 'error', refusal))
    expect(backendRunIssues(repeated)).toEqual([{ kind: 'route', name: 'create-alert', error: refusal, failed: 3, total: 3 }])
  })
})
