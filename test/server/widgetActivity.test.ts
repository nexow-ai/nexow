// @vitest-environment node
//
// server/utils/widgetActivity.ts: the row builder, the input redaction that decides what a widget
// owner may see of a request, and the per-isolate queue that must never cost a caller anything
// (no throw, no wait, silent while migration 0206 is not applied).

import { describe, it, expect, vi, beforeEach } from 'vitest'

const db = vi.hoisted(() => ({
  calls: [] as unknown[][],
  error: null as { code?: string; message?: string } | null,
  throws: false
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    rpc: async (fn: string, args: { p_rows: unknown[] }) => {
      if (db.throws) throw new Error('network down')
      if (fn !== 'log_widget_activity') return { data: null, error: { message: `unexpected ${fn}` } }
      db.calls.push(args.p_rows)
      return { data: args.p_rows.length, error: db.error }
    }
  })
}))

import {
  __peekWidgetActivity,
  __resetWidgetActivity,
  activityInvocationDetails,
  activityStoreMissing,
  buildActivityRow,
  flushWidgetActivity,
  gateActivityFor,
  logDeploymentLifecycle,
  logWidgetActivity,
  trimActivityInput
} from '~~/server/utils/widgetActivity'

const USER = '11111111-1111-4111-8111-111111111111'
const INVOCATION = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  __resetWidgetActivity()
  db.calls = []
  db.error = null
  db.throws = false
})

describe('buildActivityRow', () => {
  it('files under the lineage when it knows one, else under w:<widget id>', () => {
    expect(buildActivityRow({ userId: USER, lineageId: 'lin-1', widgetId: 'w-1', category: 'api', kind: 'endpoint', status: 'ok' })?.scope).toBe('lin-1')
    expect(buildActivityRow({ userId: USER, widgetId: 'w-1', category: 'ai', kind: 'build', status: 'ok' })?.scope).toBe('w:w-1')
  })

  it('refuses a row it cannot file: no owner, no scope, or a malformed kind', () => {
    expect(buildActivityRow({ userId: null, widgetId: 'w', category: 'ai', kind: 'build', status: 'ok' })).toBeNull()
    expect(buildActivityRow({ userId: 'not-a-uuid', widgetId: 'w', category: 'ai', kind: 'build', status: 'ok' })).toBeNull()
    expect(buildActivityRow({ userId: USER, category: 'ai', kind: 'build', status: 'ok' })).toBeNull()
    expect(buildActivityRow({ userId: USER, widgetId: 'w', category: 'ai', kind: 'Build Turn', status: 'ok' })).toBeNull()
  })

  it('drops malformed ids and clips long text instead of failing the batch', () => {
    const row = buildActivityRow({
      userId: USER,
      widgetId: 'w',
      category: 'backend',
      kind: 'job',
      status: 'error',
      invocationId: 'garbage',
      deploymentId: INVOCATION,
      name: 'n'.repeat(500),
      summary: 's'.repeat(1000),
      durationMs: -5,
      httpStatus: 503,
      credits: 0,
      caller: { id: 'nope', username: 'alice', role: 'member' }
    })!
    expect(row.invocation_id).toBeUndefined()
    expect(row.deployment_id).toBe(INVOCATION)
    expect(row.name!.length).toBe(120)
    expect(row.summary!.length).toBe(300)
    expect(row.duration_ms).toBeUndefined()
    expect(row.http_status).toBe(503)
    expect(row.credits).toBeUndefined()
    expect(row.caller_id).toBeUndefined()
    expect(row.caller_username).toBe('alice')
    expect(row.caller_role).toBe('member')
  })

  it('keeps the token breakdown and the credits charged', () => {
    const row = buildActivityRow({
      userId: USER,
      widgetId: 'w',
      category: 'ai',
      kind: 'build',
      status: 'ok',
      model: 'claude-sonnet-5-5',
      tokens: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 50, cacheWriteTokens: 0 },
      credits: 42,
      mode: 'platform'
    })!
    expect(row.tokens).toEqual({ inputTokens: 1200, outputTokens: 300, cacheReadTokens: 50, cacheWriteTokens: 0 })
    expect(row.credits).toBe(42)
    expect(row.mode).toBe('platform')
  })
})

describe('trimActivityInput', () => {
  it('redacts secrets by key, whatever the casing or separator', () => {
    const out = trimActivityInput({
      apiKey: 'abc',
      api_key: 'abc',
      'x-auth-token': 'abc',
      password: 'hunter2',
      privateKey: 'k',
      keyword: 'ok',
      monkey: 'ok',
      nested: { sessionId: 's', pinned: 'x', city: 'Paris' }
    }) as Record<string, unknown>
    expect(out.apiKey).toBe('[redacted]')
    expect(out.api_key).toBe('[redacted]')
    expect(out['x-auth-token']).toBe('[redacted]')
    expect(out.password).toBe('[redacted]')
    expect(out.privateKey).toBe('[redacted]')
    expect(out.keyword).toBe('ok')
    expect(out.monkey).toBe('ok')
    expect(out.nested).toEqual({ city: 'Paris', pinned: 'x', sessionId: '[redacted]' })
  })

  it('redacts values that look like credentials under any key', () => {
    const out = trimActivityInput({
      a: 'Bearer abc.def',
      b: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJl',
      c: 'sk_live_ABCDEFGHIJKLMNOPQRST',
      d: 'nxw_abcdefghijkl',
      e: 'f'.repeat(64),
      f: 'BTCUSDT'
    }) as Record<string, unknown>
    expect(out).toEqual({ a: '[redacted]', b: '[redacted]', c: '[redacted]', d: '[redacted]', e: '[redacted]', f: 'BTCUSDT' })
  })

  it('clips to the byte cap and says what was sent', () => {
    const out = trimActivityInput({ rows: Array.from({ length: 40 }, (_, i) => ({ i, note: 'a short note '.repeat(8) })) }) as Record<string, unknown>
    expect(out.truncated).toBe(true)
    expect(typeof out.preview).toBe('string')
    expect((out.preview as string).length).toBeLessThanOrEqual(2049)
    expect(out.bytes).toBeGreaterThan(2048)
  })

  it('is deterministic (sorted keys) and treats empty input as nothing', () => {
    expect(JSON.stringify(trimActivityInput({ b: 1, a: 2 }))).toBe('{"a":2,"b":1}')
    expect(trimActivityInput(null)).toBeUndefined()
    expect(trimActivityInput({})).toBeUndefined()
    expect(trimActivityInput('')).toBeUndefined()
  })
})

describe('activityInvocationDetails', () => {
  it('keeps the error code and the tail of the log, never more than 20 lines', () => {
    const logs = Array.from({ length: 30 }, (_, i) => ({ level: 'log', message: `line ${i}`, time: i }))
    const out = activityInvocationDetails({ input: { token: 't', q: 1 } }, { ok: false, error: { message: 'boom', code: 'E_X' }, logs })
    expect(out.input).toEqual({ q: 1, token: '[redacted]' })
    expect(out.errorCode).toBe('E_X')
    expect(out.error).toBe('boom')
    expect(out.logCount).toBe(30)
    expect((out.logTail as unknown[]).length).toBe(20)
    expect((out.logTail as { message: string }[])[19]!.message).toBe('line 29')
  })
})

describe('gateActivityFor', () => {
  it('files a gate under a valid widget id, and adds nothing otherwise', () => {
    expect(gateActivityFor('w-1', 'title')).toEqual({ activity: { widgetId: 'w-1', kind: 'title', event: undefined } })
    expect(gateActivityFor(undefined, 'title')).toEqual({})
    expect(gateActivityFor('x'.repeat(200), 'title')).toEqual({})
  })
})

describe('the queue', () => {
  it('writes queued rows in one call, off the caller\'s path', async () => {
    logWidgetActivity({ userId: USER, widgetId: 'w', category: 'ai', kind: 'build', status: 'ok' })
    logWidgetActivity([
      { userId: USER, lineageId: 'l', category: 'api', kind: 'endpoint', status: 'ok' },
      { userId: null, lineageId: 'l', category: 'api', kind: 'endpoint', status: 'ok' } // unfileable: skipped
    ])
    expect(db.calls).toHaveLength(0) // nothing awaited by the caller
    await flushWidgetActivity()
    expect(db.calls).toHaveLength(1)
    expect(db.calls[0]).toHaveLength(2)
    expect(__peekWidgetActivity()).toHaveLength(0)
  })

  it('rides the request\'s waitUntil when there is one', async () => {
    const waitUntil = vi.fn()
    logWidgetActivity({ userId: USER, widgetId: 'w', category: 'ai', kind: 'build', status: 'ok' }, { event: { waitUntil } as never })
    expect(waitUntil).toHaveBeenCalledTimes(1)
    await waitUntil.mock.calls[0]![0]
    expect(db.calls).toHaveLength(1)
  })

  it('sheds detail first under a burst, keeping every count', async () => {
    for (let i = 0; i < 300; i++) {
      logWidgetActivity({ userId: USER, lineageId: 'l', category: 'api', kind: 'endpoint', status: 'ok', details: { i } })
    }
    const queued = __peekWidgetActivity()
    expect(queued).toHaveLength(300)
    expect(queued.slice(0, 250).every((r) => r.detail === undefined && r.details)).toBe(true)
    expect(queued.slice(250).every((r) => r.detail === false && r.details === undefined)).toBe(true)
  })

  it('goes quiet for a while when 0206 is not applied, and never throws', async () => {
    db.error = { code: 'PGRST202', message: 'Could not find the function public.log_widget_activity(p_rows) in the schema cache' }
    logWidgetActivity({ userId: USER, widgetId: 'w', category: 'ai', kind: 'build', status: 'ok' })
    await flushWidgetActivity()
    expect(db.calls).toHaveLength(1)
    // Backed off: new rows are not even queued.
    logWidgetActivity({ userId: USER, widgetId: 'w', category: 'ai', kind: 'build', status: 'ok' })
    expect(__peekWidgetActivity()).toHaveLength(0)
  })

  it('survives a thrown client', async () => {
    db.throws = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    logWidgetActivity({ userId: USER, widgetId: 'w', category: 'ai', kind: 'build', status: 'ok' })
    await expect(flushWidgetActivity()).resolves.toBeUndefined()
    warn.mockRestore()
  })

  it('recognises the errors a not-yet-migrated database answers with', () => {
    expect(activityStoreMissing({ code: 'PGRST205' })).toBe(true)
    expect(activityStoreMissing({ code: 'PGRST202' })).toBe(true)
    expect(activityStoreMissing({ code: '42P01' })).toBe(true)
    expect(activityStoreMissing({ code: '23505', message: 'duplicate' })).toBe(false)
    expect(activityStoreMissing(null)).toBe(false)
  })

  it('files a lifecycle row under the deployer and the lineage', async () => {
    logDeploymentLifecycle(
      { id: INVOCATION, deployer_id: USER, widget_id: 'w', lineage_id: 'lin', slug: 'my-app', version_id: 'v3' },
      'deploy',
      'ok',
      null
    )
    await flushWidgetActivity()
    expect(db.calls[0]![0]).toMatchObject({
      user_id: USER,
      scope: 'lin',
      category: 'lifecycle',
      kind: 'deploy',
      name: 'my-app',
      deployment_id: INVOCATION,
      details: { versionId: 'v3' }
    })
  })
})

describe('rows that stand for more than one event, or for a PC', () => {
  it('carries a stream\'s tick count and failures, and a PC\'s own scope', () => {
    const stream = buildActivityRow({ userId: USER, widgetId: 'w', category: 'network', kind: 'stream', status: 'ok', count: 15, errorCount: 20 })!
    expect(stream).toMatchObject({ scope: 'w:w', count: 15, error_count: 15 })
    const pc = buildActivityRow({ userId: USER, scopeKey: 'vm:abc', category: 'compute', kind: 'vm-run', status: 'ok', credits: 37, detail: false })!
    expect(pc).toMatchObject({ scope: 'vm:abc', credits: 37, detail: false })
    expect(pc.count).toBeUndefined()
  })
})
